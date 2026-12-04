@echo off
REM Run this ONCE on each PC that opens the dashboard, so the browser trusts the
REM office server's certificate (no more "connection is not private" warning).
REM Must be run as Administrator (right-click -> Run as administrator).
REM
REM Put cert.pem (from the server's data folder) next to this file, or run it
REM from the project folder where it is at data\cert.pem.
set "CERT=%~dp0cert.pem"
if not exist "%CERT%" set "CERT=%~dp0data\cert.pem"

if not exist "%CERT%" (
  echo Certificate not found.
  echo Copy cert.pem from the server's data folder next to this file and run it again.
  pause
  exit /b 1
)

echo Installing the dashboard certificate into Trusted Root...
certutil -addstore -f Root "%CERT%"
if errorlevel 1 (
  echo.
  echo FAILED. Right-click this file and choose "Run as administrator".
) else (
  echo.
  echo Done. Restart your browser, then open the dashboard address, e.g.
  echo   https://SERVER-ADDRESS:4443/local-login
)
pause
