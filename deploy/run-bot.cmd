@echo off
rem Runs the bot and starts it again if it stops. Started at logon by the LocalLuckBot task.
cd /d "%~dp0.."
:loop
"C:\Program Files\nodejs\node.exe" src\index.js >> data\bot.log 2>&1
timeout /t 10 /nobreak >nul
goto loop
