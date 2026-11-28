@echo off
REM Run this ONCE on each PC that opens the dashboard at https://192.168.10.8:5173
REM Must be run as Administrator (right-click -> Run as administrator).
set "CERT=%~dp0data\cert.pem"

if not exist "%CERT%" (
  echo Certificate not found: %CERT%
  echo On the host PC run: npm run cert:generate
  pause
  exit /b 1
)

echo Installing the local dashboard certificate into Trusted Root...
certutil -addstore -f Root "%CERT%"
if errorlevel 1 (
  echo.
  echo FAILED. Right-click this file and choose "Run as administrator".
) else (
  echo.
  echo Done. Restart your browser, then open:
  echo   https://192.168.10.8:5173
)
pause
