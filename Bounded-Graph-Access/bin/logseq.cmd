@echo off
REM bounded-graph-access — PowerShell / cmd entry point.
REM Must sit in a directory that precedes WindowsApps on the Windows PATH,
REM or PowerShell resolves logseq straight to the real CLI and this is skipped.
node "%~dp0..\src\main.js" %*
