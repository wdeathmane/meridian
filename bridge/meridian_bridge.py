"""
Meridian device bridge.

A small JSON-lines server over stdin/stdout that the desktop app spawns to talk
to iPhones/iPads through Apple's developer services (via pymobiledevice3).

Request : {"id": 1, "cmd": "devices" | "pair" | "set" | "clear" | "status", ...args}
Response: {"id": 1, "ok": true, "result": {...}}
          {"id": 1, "ok": false, "error": {"code": "...", "message": "..."}}

Everything here uses the same developer-tooling path Xcode uses to simulate a
location on a device the user owns, has unlocked, has trusted this computer
on, and has switched into Developer Mode. Nothing here touches Apple ID,
iCloud, Find My, or any third-party account.
"""
from __future__ import annotations

import asyncio
import json
import logging
import sys
from contextlib import AsyncExitStack
from typing import Any, Optional

logging.basicConfig(stream=sys.stderr, level=logging.WARNING)


class BridgeError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class Session:
    """An open location-simulation channel to one device."""

    def __init__(self, stack: AsyncExitStack, sim: Any, transport: str):
        self.stack = stack
        self.sim = sim
        self.transport = transport


sessions: dict[str, Session] = {}


def _major(version: Optional[str]) -> int:
    try:
        return int(str(version).split(".")[0])
    except (ValueError, TypeError):
        return 0


async def _tunnels() -> Optional[dict]:
    """UDIDs served by a running tunneld, or None when tunneld is not running."""
    from pymobiledevice3.exceptions import TunneldConnectionError
    from pymobiledevice3.tunneld.api import get_tunneld_tunnels

    try:
        return await get_tunneld_tunnels()
    except (TunneldConnectionError, OSError):
        return None


async def cmd_devices(_: dict) -> dict:
    from pymobiledevice3 import usbmux
    from pymobiledevice3.exceptions import ConnectionFailedToUsbmuxdError
    from pymobiledevice3.lockdown import create_using_usbmux

    try:
        mux_devices = await usbmux.list_devices()
    except (ConnectionFailedToUsbmuxdError, OSError) as e:
        raise BridgeError(
            "usbmux_unavailable",
            "Apple Mobile Device Service is not reachable. Install Apple's \"Apple Devices\" app "
            f"(or iTunes) from the Microsoft Store, then reconnect the device. ({e})",
        ) from e

    tunnels = await _tunnels()
    devices: dict[str, dict] = {}
    for mux in mux_devices:
        entry = devices.setdefault(
            mux.serial,
            {"udid": mux.serial, "connections": [], "paired": False, "name": None, "model": None,
             "osVersion": None, "developerMode": None, "tunnel": False,
             # An open developer session is not the same thing as "connected": report it separately.
             "session": sessions[mux.serial].transport if mux.serial in sessions else None},
        )
        if mux.connection_type not in entry["connections"]:
            entry["connections"].append(mux.connection_type)
        if entry["paired"]:
            continue
        try:
            lockdown = await create_using_usbmux(
                serial=mux.serial, connection_type=mux.connection_type, autopair=False
            )
        except Exception as e:  # not trusted yet, locked, etc.
            entry["error"] = f"{type(e).__name__}: {e}"
            continue
        try:
            info = lockdown.short_info
            entry["paired"] = bool(getattr(lockdown, "paired", True))
            entry["name"] = info.get("DeviceName")
            entry["model"] = getattr(lockdown, "display_name", None) or info.get("ProductType")
            entry["osVersion"] = info.get("ProductVersion")
            entry.pop("error", None)
            if entry["paired"]:
                try:
                    entry["developerMode"] = bool(await lockdown.get_developer_mode_status())
                except Exception:
                    entry["developerMode"] = None
        finally:
            await lockdown.close()
        entry["needsTunnel"] = _major(entry["osVersion"]) >= 17
        entry["tunnel"] = bool(tunnels and mux.serial in tunnels)

    return {"devices": list(devices.values()), "tunneldRunning": tunnels is not None}


async def cmd_pair(args: dict) -> dict:
    """Start the standard "Trust This Computer?" flow. The user must accept on the device."""
    from pymobiledevice3.exceptions import PairingDialogResponsePendingError, PasswordRequiredError, UserDeniedPairingError
    from pymobiledevice3.lockdown import create_using_usbmux

    try:
        lockdown = await create_using_usbmux(serial=args["udid"], autopair=True, pair_timeout=60)
    except PasswordRequiredError as e:
        raise BridgeError("device_locked", "Unlock the device, then try again.") from e
    except PairingDialogResponsePendingError as e:
        raise BridgeError("trust_pending", "Tap Trust on the device, then try again.") from e
    except UserDeniedPairingError as e:
        raise BridgeError("trust_denied", "Pairing was declined on the device.") from e
    await lockdown.close()
    return {"paired": True}


async def _open_session(udid: str) -> Session:
    from pymobiledevice3 import usbmux
    from pymobiledevice3.exceptions import AlreadyMountedError, TunneldConnectionError
    from pymobiledevice3.lockdown import create_using_usbmux
    from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel
    from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
    from pymobiledevice3.services.dvt.instruments.location_simulation import LocationSimulation
    from pymobiledevice3.services.mobile_image_mounter import auto_mount
    from pymobiledevice3.services.simulate_location import DtSimulateLocation
    from pymobiledevice3.tunneld.api import get_tunneld_device_by_udid

    try:
        lockdown = await create_using_usbmux(serial=udid, autopair=False)
    except Exception as e:
        raise BridgeError("not_connected", f"Device is not connected or not trusted: {e}") from e

    stack = AsyncExitStack()
    try:
        try:
            if not await lockdown.get_developer_mode_status():
                raise BridgeError(
                    "developer_mode_off",
                    "Developer Mode is off. On the device: Settings > Privacy & Security > Developer Mode.",
                )
        except BridgeError:
            raise
        except Exception:
            pass  # iOS < 16 has no Developer Mode switch

        if _major(lockdown.product_version) >= 17:
            await lockdown.close()
            # iOS 17+ only exposes developer services through a tunnel.
            # 1) In-process userspace tunnel over USB: no administrator rights needed.
            #    Only one can exist per process, so release any other device's first.
            for other in [u for u, s in sessions.items() if s.transport.startswith("dvt-userspace")]:
                await _close_session(other)
            rsd = None
            transport = "dvt-userspace"
            userspace_error: Optional[Exception] = None
            try:
                # Over the cable when there is one; otherwise RemotePairing over the local network
                # (experimental: needs "Show this iPhone when on Wi-Fi" and drops when the phone locks).
                on_usb = any(d.serial == udid and d.connection_type == "USB" for d in await usbmux.list_devices())
                if not on_usb:
                    transport = "dvt-userspace-network"
                rsd = await stack.enter_async_context(
                    UserspaceRsdTunnel(serial=udid, autopair=False, remotepairing=not on_usb)
                )
            except Exception as e:
                userspace_error = e
            # 2) Fallback: a tunneld the user started with administrator rights.
            if rsd is None:
                transport = "dvt-tunneld"
                try:
                    rsd = await get_tunneld_device_by_udid(udid)
                except (TunneldConnectionError, OSError):
                    rsd = None
                if rsd is None:
                    raise BridgeError(
                        "tunnel_required",
                        "Could not open the iOS 17+ developer tunnel "
                        f"({type(userspace_error).__name__}: {userspace_error}). Keep the device unlocked and "
                        "connected by cable and try again, or start the administrator tunnel service from the "
                        "Devices page as a fallback.",
                    )
                stack.push_async_callback(rsd.close)
            try:
                await auto_mount(rsd)  # personalized developer disk image; needed after each device restart
            except AlreadyMountedError:
                pass
            dvt = await stack.enter_async_context(DvtProvider(rsd))
            sim = await stack.enter_async_context(LocationSimulation(dvt))
            return Session(stack, sim, transport)

        stack.push_async_callback(lockdown.close)
        try:
            await auto_mount(lockdown)  # developer disk image; downloaded on first use
        except AlreadyMountedError:
            pass
        return Session(stack, DtSimulateLocation(lockdown), "lockdown")
    except BaseException:
        await stack.aclose()
        raise


async def _close_session(udid: str) -> None:
    session = sessions.pop(udid, None)
    if session:
        try:
            await session.stack.aclose()
        except Exception:
            pass


async def cmd_set(args: dict) -> dict:
    udid = args["udid"]
    lat, lon = float(args["lat"]), float(args["lon"])
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise BridgeError("bad_coordinates", "Latitude/longitude out of range.")
    for attempt in (1, 2):
        session = sessions.get(udid)
        if session is None:
            session = sessions[udid] = await _open_session(udid)
        try:
            await session.sim.set(lat, lon)
            return {"applied": True, "transport": session.transport}
        except Exception as e:
            # The channel may have gone stale (device slept, cable bumped): reopen once.
            await _close_session(udid)
            if attempt == 2:
                raise BridgeError("set_failed", f"{type(e).__name__}: {e}") from e
    raise AssertionError("unreachable")


async def cmd_clear(args: dict) -> dict:
    udid = args["udid"]
    session = sessions.get(udid)
    try:
        if session is None:
            session = sessions[udid] = await _open_session(udid)
        await session.sim.clear()
    finally:
        await _close_session(udid)
    return {"cleared": True}


async def cmd_status(_: dict) -> dict:
    from importlib.metadata import PackageNotFoundError, version

    try:
        library_version = version("pymobiledevice3")
    except PackageNotFoundError:
        library_version = None
    usbmux_ok = True
    try:
        from pymobiledevice3 import usbmux

        await usbmux.list_devices()
    except Exception:
        usbmux_ok = False
    return {
        "library": "pymobiledevice3",
        "version": library_version,
        "usbmux": usbmux_ok,
        "python": sys.version.split()[0],
        "simulating": list(sessions.keys()),
        "tunneldRunning": (await _tunnels()) is not None,
    }


COMMANDS = {"devices": cmd_devices, "pair": cmd_pair, "set": cmd_set, "clear": cmd_clear, "status": cmd_status}


def _reply(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


async def main() -> None:
    loop = asyncio.get_running_loop()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            handler = COMMANDS.get(req.get("cmd"))
            if handler is None:
                raise BridgeError("unknown_command", f"Unknown command: {req.get('cmd')}")
            _reply({"id": req_id, "ok": True, "result": await handler(req)})
        except BridgeError as e:
            _reply({"id": req_id, "ok": False, "error": {"code": e.code, "message": e.message}})
        except Exception as e:  # never let one bad request kill the bridge
            _reply({"id": req_id, "ok": False, "error": {"code": "internal", "message": f"{type(e).__name__}: {e}"}})

    # stdin closed: the app is quitting. Put every device back on real GPS.
    for udid in list(sessions):
        try:
            await sessions[udid].sim.clear()
        except Exception:
            pass
        await _close_session(udid)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(main())
