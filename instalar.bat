@echo off
cd /d "%~dp0"
title Instalando o Assistente
echo ============================================
echo   Instalando o Assistente de WhatsApp
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado.
  echo Instale o Node.js LTS em https://nodejs.org e rode este arquivo de novo.
  pause
  exit /b 1
)
for /f "tokens=1 delims=v." %%v in ('node -v') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 20 (
  echo [ERRO] Node.js muito antigo. Precisa da versao 20 ou mais nova.
  echo Instale o Node.js LTS em https://nodejs.org
  pause
  exit /b 1
)
echo [ok] Node.js encontrado.

echo.
echo [1/3] Instalando as dependencias do assistente...
call npm.cmd install --no-audit --no-fund
if errorlevel 1 (
  echo [ERRO] Falha ao instalar as dependencias. Verifique a internet.
  pause
  exit /b 1
)

echo.
echo [2/3] Instalando o 9router (IA gratis)...
call npm.cmd install -g 9router --no-audit --no-fund
if errorlevel 1 (
  echo [ERRO] Falha ao instalar o 9router. Verifique a internet.
  pause
  exit /b 1
)

echo.
echo [3/3] Copiando a configuracao do 9router...
if exist "%APPDATA%\9router\db" (
  echo [ok] Este PC ja tem configuracao do 9router. Mantive a existente.
) else if exist "%~dp09router-dados" (
  xcopy "%~dp09router-dados" "%APPDATA%\9router\" /E /I /Y /Q >nul
  echo [ok] Configuracao copiada.
) else (
  echo [atencao] Sem configuracao do 9router para copiar.
  echo Depois de abrir o iniciar.bat, acesse http://localhost:20128 no navegador,
  echo entre na conta, crie uma chave de API e coloque no arquivo .env
)

echo.
echo ============================================
echo   Pronto! Agora abra o arquivo iniciar.bat
echo ============================================
pause
