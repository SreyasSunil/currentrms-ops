@echo off
REM Run this ONCE on each Windows PC so the browser trusts the office server
REM (no more "connection is not private"). Run as Administrator.
REM
REM It installs the office CA. Get it from https://SERVER-ADDRESS/office-ca.crt
REM (or the sign-in page link) and put it next to this file, or run this from
REM the project folder where it is at data\office-ca.pem.
REM Because it is a CA, later certificate renewals stay trusted.
set "CERT=%~dp0currentrms-ops-office-ca.crt"
if not exist "%CERT%" set "CERT=%USERPROFILE%\Downloads\currentrms-ops-office-ca.crt"
if not exist "%CERT%" set "CERT=%~dp0office-ca.crt"
if not exist "%CERT%" set "CERT=%~dp0data\office-ca.pem"

if not exist "%CERT%" (
  echo Office CA not found.
  echo Download https://SERVER-ADDRESS/office-ca.crt next to this file and run it again.
  pause
  exit /b 1
)

echo Installing the Current RMS Ops office CA into Trusted Root...
certutil -addstore -f Root "%CERT%"
if errorlevel 1 (
  echo.
  echo FAILED. Right-click this file and choose "Run as administrator".
) else (
  echo.
  echo Done. Restart your browser, then open the dashboard, e.g.
  echo   https://SERVER-ADDRESS/local-login
)
pause
