@echo off
title PodSync Hub
echo ====================================================
echo           Starting PodSync Hub...
echo ====================================================
echo Opening Host Dashboard in your default browser...
start http://localhost:3000
node server.js
pause
