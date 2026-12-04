@echo off
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
(
  echo @echo off
  echo start "Assistente WhatsApp" /min "%~dp0iniciar.bat"
) > "%STARTUP%\Assistente WhatsApp.bat"
echo Pronto: o assistente vai iniciar sozinho sempre que o Windows ligar.
echo Para desfazer, rode o arquivo parar-de-iniciar-com-o-windows.bat
pause
