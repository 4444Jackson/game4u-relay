@echo off
cd /d "%~dp0"
setlocal

REM ===== 路线② rtc-relay 远程联机主机启动器（服务器当房主 + werift；结构=参考 start-relay-tunnel.bat）=====
REM 1. 构建客户端包（vite build）
REM 2. 释放端口 8123
REM 3. 后台启动 relay.cjs（输出直接打到本窗口，不另写日志文件）
REM 4. 后台启动 Cloudflare Tunnel（quick），完整日志 -> tunnel.log
REM 5. 等公网网址出现，用大框打出（仅屏幕显示，不落文件）
REM 6. 等待用户"按任意键"停止 -> 统一清理 cloudflared + relay + 删除 tunnel.log
REM    停止请用"按任意键"，不要用 Ctrl+C（Ctrl+C 会跳过清理、残留进程）

echo 正在构建客户端包（vite build）...
"C:\Users\Lenovo\.workbuddy\binaries\node\versions\22.22.2\node.exe" node_modules/vite/bin/vite.js build
if errorlevel 1 (
  echo [!] vite build FAILED - relay NOT started (stale dist avoided^).
  REM build 失败也要清残留进程：上次若 Ctrl+C 关闭会残留旧 relay/cloudflared 仍服务旧 dist，
  REM 不清的话用户访问 tunnel 网址 = 旧代码且无提示（对齐路线①的修复）。
  echo 清理可能残留的旧 relay/cloudflared 进程...
  powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*relay.cjs*') -or $_.Name -eq 'cloudflared.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
  pause >nul
  goto :EOF
)

REM ===== 释放端口 8123（按端口而非写死 PID）=====
for /f "tokens=5" %%a in ('netstat -ano ^| findstr /i "LISTENING" ^| findstr ":8123"') do (
  echo 端口 8123 被 PID %%a 占用 - 正在终止
  taskkill /PID %%a /F
)

REM ===== 释放可能残留的旧 tunnel（上次 Ctrl+C 留下的孤儿 cloudflared，按命令行匹配 localhost:8123）=====
for /f "delims=" %%p in ('powershell -NoProfile -Command "((Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cloudflared.exe' -and $_.CommandLine -like '*localhost:8123*' }) | Select-Object -First 1).ProcessId"') do (
  echo 残留 tunnel 进程 PID %%p - 正在终止
  taskkill /PID %%p /F
)

echo 正在后台启动 relay.cjs（路线②：服务器当房主 + werift）...
start /B "relay" "C:\Users\Lenovo\.workbuddy\binaries\node\versions\22.22.2\node.exe" relay.cjs

echo 正在后台启动 Cloudflare Tunnel（quick tunnel）...
echo 它的完整输出已保存到 tunnel.log（未屏蔽）。
start /B "cfd" "D:\WorkBuddy_Binaries\tools\cloudflared\cloudflared.exe" tunnel --url http://localhost:8123 > tunnel.log 2>&1
REM 记录 cloudflared PID，停止时精确清理（不靠进程名误杀）
set CFD_PID=
for /f "delims=" %%p in ('powershell -NoProfile -Command "((Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cloudflared.exe' -and $_.CommandLine -like '*localhost:8123*' }) | Select-Object -First 1).ProcessId"') do set "CFD_PID=%%p"

REM ===== 等待公网网址 + 确认 origin(relay) 已就绪（最多 30 秒）=====
REM 避免"假上线"：cloudflared 拿到网址不代表 relay 已监听 8123，
REM 两者都满足才算就绪，否则提前访问会踩 Cloudflare Error 1033（origin 不可达）。
set WAIT_C=0
:WAIT_LOOP
ping -n 2 127.0.0.1 >nul
set /a WAIT_C+=1
REM 条件1：cloudflared 已拿到公网网址
set GOT_URL=0
findstr /i "https://" tunnel.log | findstr /i "trycloudflare" >nul 2>&1
if not errorlevel 1 set GOT_URL=1
REM 条件2：relay.cjs 已在 8123 监听（origin 真正存活）
set RELAY_UP=0
netstat -ano | findstr /i "LISTENING" | findstr ":8123" >nul 2>&1
if not errorlevel 1 set RELAY_UP=1
if %GOT_URL%==1 if %RELAY_UP%==1 goto URL_FOUND
if %WAIT_C% GEQ 30 goto CHECK_TIMEOUT
goto WAIT_LOOP

:CHECK_TIMEOUT
REM 30 秒仍不满足：分情况提示，避免把"relay 没起来"误报成"隧道没连上"
if %GOT_URL%==1 (
  echo.
  echo [!] cloudflared 已连上，但 relay 未在 8123 监听（origin 没起来）。
  echo     常见原因：werift 未装好 / 端口仍被占用 / relay.cjs 启动崩溃。请查看上方 relay 输出。
  if defined CFD_PID taskkill /F /PID %CFD_PID% >nul 2>&1
  powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*relay.cjs*') -or $_.Name -eq 'cloudflared.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
  del /f /q tunnel.log 2>nul
  echo     已停止并清理。"按任意键"退出。
  pause >nul
  goto :EOF
)
goto TUNNEL_FAIL

:URL_FOUND
set CF_URL=
for /f "tokens=2 delims=|" %%s in ('findstr /i "https://" tunnel.log ^| findstr /i "trycloudflare"') do (
  for %%i in (%%s) do (
    echo %%i | findstr /i "https://" >nul && set "CF_URL=%%i"
  )
)
if "%CF_URL%"=="" (
  for /f "tokens=*" %%a in ('findstr /i "trycloudflare" tunnel.log') do (
    for %%i in (%%a) do (
      echo %%i | findstr /i "https://" >nul && set "CF_URL=%%i"
    )
  )
)
if "%CF_URL%"=="" goto TUNNEL_FAIL

echo.
echo ============================================================
echo   路线② 远程链接已就绪 - 把这个发给你的朋友：
echo.
echo      %CF_URL%
echo.
echo   （cloudflared 完整日志：tunnel.log）
echo ============================================================
REM ===== 手机扫码打开（生成二维码图片并自动打开，无需手动输入网址）=====
REM 纯 bat 侧逻辑，不碰游戏本体：node 脚本生成 qr-room.gif，系统默认看图工具打开。
REM 每次生成前先删上次 URL 的过期码（CF 每次 URL 都变，旧码无用）。
del /f /q qr-room.gif 2>nul
"C:\Users\Lenovo\.workbuddy\binaries\node\versions\22.22.2\node.exe" show-qr.cjs "%CF_URL%"
if exist qr-room.gif start "" qr-room.gif
echo.
echo 隧道已上线，relay 运行中。停止时请"按任意键"干净退出（不要用 Ctrl+C）。
echo.
pause >nul
goto CLEANUP

:TUNNEL_FAIL
echo.
echo [!] 30 秒内隧道未启动。
echo     查看 tunnel.log 排查（常见：没联网 / 防火墙拦截 / cloudflared.exe 路径不对）。
if defined CFD_PID taskkill /F /PID %CFD_PID% >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cloudflared.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
del /f /q tunnel.log 2>nul
echo     已停止并清理。"按任意键"退出。
pause >nul
goto :EOF

:CLEANUP
echo.
echo 正在停止隧道与 relay...
if defined CFD_PID taskkill /F /PID %CFD_PID% >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*relay.cjs*') -or $_.Name -eq 'cloudflared.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
del /f /q tunnel.log 2>nul
del /f /q qr-room.gif 2>nul
echo 已全部停止。
