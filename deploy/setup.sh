#!/usr/bin/env bash
# One-time setup for the LocalLuck bot on an Ubuntu VM.
# Run on the VM after uploading DiscordBot/ and SpinGame/ to the home folder:
#   bash ~/DiscordBot/deploy/setup.sh
set -e

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

cd ~/DiscordBot
npm install --omit=dev

# Point the bot at the uploaded player data.
if ! grep -q '^PLAYERS_DIR=' .env 2>/dev/null; then
  echo "PLAYERS_DIR=$HOME/SpinGame/players" >> .env
fi

sudo npm install -g pm2
pm2 delete locallluck >/dev/null 2>&1 || true
pm2 start src/index.js --name locallluck
pm2 save
sudo env PATH="$PATH" pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null

echo
echo "Done. The bot is running and will start again after reboots."
echo "Check it with: pm2 logs locallluck"
