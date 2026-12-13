@echo off
title M&S Multi-Market PLP Validator
cd /d "%~dp0"

echo ==================================================
echo   M^&S Multi-Market PLP Validator
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js is not installed on this computer.
    echo Please install Node.js ^(v22 or v24 LTS^) from https://nodejs.org/
    echo Then double-click Start_MS_Validator.bat again.
    echo.
    pause
    exit /b 1
)

if not exist "node_modules\" (
    echo First-time setup: installing required packages...
    call npm install
    if errorlevel 1 (
        echo.
        echo [ERROR] Package installation failed. Please check your internet connection.
        pause
        exit /b 1
    )
    echo Setup complete!
    echo.
)

if not exist ".env" (
    if exist ".env.example" (
        copy /y ".env.example" ".env" >nul
        echo [INFO] Created .env from .env.example.
        echo        ^(Optional: open .env in Notepad to add an AI API key for AI visual checks.^)
        echo.
    )
)

node run-validator.mjs
echo.
echo ==================================================
echo   Validation finished! Reports are saved in:
echo   %~dp0reports
echo ==================================================
if exist "reports\" start "" "reports"
pause
