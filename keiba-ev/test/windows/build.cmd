@echo off
rem Builds the stand-in JV-Link for both 32-bit and 64-bit.  build.cmd OUTPUT_FOLDER
setlocal
set OUT=%~f1
for /f "usebackq delims=" %%v in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -property installationPath`) do set VS=%%v
call :one x86 win32 32 || exit /b 1
call :one x64 x64 64 || exit /b 1
exit /b 0

:one
setlocal
call "%VS%\VC\Auxiliary\Build\vcvarsall.bat" %1 >nul || exit /b 1
if not exist "%OUT%\%3" mkdir "%OUT%\%3"
cd /d "%OUT%\%3"
midl /nologo /env %2 /tlb fakejv.tlb /h fakejv_h.h /iid fakejv_i.c /proxy nul /dlldata nul "%~dp0fakejv.idl" || exit /b 1
cl /nologo /LD /EHsc /utf-8 /I. "%~dp0fakejv.cpp" fakejv_i.c ole32.lib oleaut32.lib /Fefakejv.dll /link /DEF:"%~dp0fakejv.def" || exit /b 1
exit /b 0
