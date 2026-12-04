@echo off
cd /d "%~dp0"
title Assistente WhatsApp

REM Sobe a IA gratis (9router) se ela ainda nao estiver rodando
netstat -ano | findstr ":20128" | findstr "LISTENING" >nul
if errorlevel 1 (
  echo Iniciando a IA gratis - 9router...
  start "9router" /min cmd /c 9router
  timeout /t 15 /nobreak >nul
)

REM Roda o assistente e reinicia sozinho se ele parar
:loop
echo [%date% %time%] Iniciando o assistente...
node --env-file=.env index.js
echo.
echo [%date% %time%] O assistente parou. Reiniciando em 15 segundos...
echo Para encerrar de vez, feche esta janela.
timeout /t 15 /nobreak >nul
goto loop
