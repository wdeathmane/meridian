# Reads this computer's position from the Windows location service and prints one JSON line.
# Used by hostLocation.js. Requires "Location services" and desktop-app access to be on in Windows Settings.
$ErrorActionPreference = 'Stop'
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Devices.Geolocation.Geolocator, Windows.Devices.Geolocation, ContentType = WindowsRuntime]

    # WinRT async operations have to be bridged to .NET tasks by hand in Windows PowerShell.
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
        Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
        Select-Object -First 1
    function Await($operation, [Type]$resultType) {
        $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
        if (-not $task.Wait(20000)) { throw 'Timed out waiting for the Windows location service.' }
        $task.Result
    }

    $access = Await ([Windows.Devices.Geolocation.Geolocator]::RequestAccessAsync()) ([Windows.Devices.Geolocation.GeolocationAccessStatus])
    if ("$access" -ne 'Allowed') {
        @{ ok = $false; code = 'denied'; message = 'Location access is off. Turn on Location services and "Let desktop apps access your location" in Windows Settings > Privacy & security > Location.' } | ConvertTo-Json -Compress
        exit 0
    }
    $locator = New-Object Windows.Devices.Geolocation.Geolocator
    $locator.DesiredAccuracy = [Windows.Devices.Geolocation.PositionAccuracy]::High
    $position = Await ($locator.GetGeopositionAsync()) ([Windows.Devices.Geolocation.Geoposition])
    $c = $position.Coordinate
    @{ ok = $true; lat = $c.Point.Position.Latitude; lon = $c.Point.Position.Longitude; acc = $c.Accuracy; source = "$($c.PositionSource)" } | ConvertTo-Json -Compress
} catch {
    $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }
    @{ ok = $false; code = "unavailable"; message = "Windows could not determine a location: $($e.Message.Trim())" } | ConvertTo-Json -Compress
}
