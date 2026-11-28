#!/bin/bash
# LES ÉLITES — deploy the site WITH its functions (forms, e-mails, AI agents).
# Double-click this file (first time: right-click → Open). Needs Node.js 20+ (nodejs.org).
cd "$(dirname "$0")" || exit 1
fail() { echo; echo "Something failed above. Copy the last lines and send them to Claude."; read -r -p "Press Enter to close"; exit 1; }
echo "=== 1/4 Installing dependencies..."; npm install || fail
echo "=== 2/4 Signing in to Netlify (a browser window opens the first time)..."; npx --yes netlify-cli login || fail
echo "=== 3/4 Linking this folder to your Netlify site (pick the site of leselitespublishinghouse.com)..."; npx --yes netlify-cli link || fail
echo "=== 4/4 Building and deploying to production..."; npx --yes netlify-cli deploy --build --prod || fail
echo; echo "DONE. Check that the list above shows the functions: submit, ai-agents-background, ai-agents-poll."
read -r -p "Press Enter to close"
