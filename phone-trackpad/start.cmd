@echo off
title Phone Trackpad
node "%~dp0server.js" %*
if errorlevel 1 pause
