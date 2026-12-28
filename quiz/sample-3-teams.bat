@echo off
rem Practice run with 3 teams, kept apart from the real competition scores
cd /d "%~dp0"
set TEAMS=3
set DATA_DIR=%~dp0data\sample
start "" /b cmd /c "timeout /t 2 >nul & start http://localhost:3000/host"
node server.js
pause
