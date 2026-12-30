@echo off
rem Class 8 Indian History quiz: 8 teams, Round 1 questions
cd /d "%~dp0"
set TEAMS=8
set DATA_DIR=%~dp0data\history
set QUESTIONS=history-quiz\app-round1.txt
set OPEN_BROWSER=1
node server.js
pause
