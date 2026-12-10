@echo off
setlocal
title The Makster Game Show
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode

if exist "node_modules\" goto installed
echo Installing the show for the first time. This needs internet and takes about a minute...
call npm install
if errorlevel 1 goto installfailed
:installed

rem Already running? Just open the windows again.
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\open-show.ps1" -CheckOnly
if not errorlevel 1 goto alreadyrunning

rem Open the host panel and the TV display as soon as the server is up.
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "scripts\open-show.ps1"

set RESTARTS=0
:run
node server.js
if not errorlevel 1 goto end
set /a RESTARTS+=1
if %RESTARTS% GEQ 5 goto crashed
rem After a crash, carry on with the same game instead of starting a new run.
set MAKSTER_RESUME=1
echo.
echo The show server stopped unexpectedly. Restarting in 3 seconds - your game is saved...
ping -n 4 127.0.0.1 >nul
goto run

:alreadyrunning
echo The show is already running. Opening the host panel and the TV display...
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "scripts\open-show.ps1"
ping -n 3 127.0.0.1 >nul
goto end

:nonode
echo Node.js is not installed. Install the LTS version from https://nodejs.org
echo then double-click this file again.
start "" https://nodejs.org
pause
goto end

:installfailed
echo.
echo Installing failed. Check the internet connection and try again.
pause
goto end

:crashed
echo.
echo The show server keeps stopping. Read the error above, fix it, then double-click this file again.
pause

:end
endlocal
