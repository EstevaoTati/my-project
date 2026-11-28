@echo off
REM LES ELITES - deploy the site WITH its functions (forms, e-mails, AI agents).
REM Double-click this file. Needs Node.js 20+ (nodejs.org).
cd /d "%~dp0"
echo === 1/4 Installing dependencies...
call npm install || goto :fail
echo === 2/4 Signing in to Netlify (a browser window opens the first time)...
call npx --yes netlify-cli login || goto :fail
echo === 3/4 Linking this folder to your Netlify site (pick the site of leselitespublishinghouse.com)...
call npx --yes netlify-cli link || goto :fail
echo === 4/4 Building and deploying to production...
call npx --yes netlify-cli deploy --build --prod || goto :fail
echo.
echo DONE. Check that the list above shows the functions: submit, ai-agents-background, ai-agents-poll.
pause
exit /b 0
:fail
echo.
echo Something failed above. Copy the red/last lines and send them to Claude.
pause
exit /b 1
