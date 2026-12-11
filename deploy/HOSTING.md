# Hosting the bot on an Oracle Always Free VM

Create the VM first: Ubuntu 24.04 (not Minimal), shape VM.Standard.E2.1.Micro,
default network settings with a public IP, and download the SSH private key.
Below, `KEY` is that key file and `IP` is the VM's public IP. The login name is `ubuntu`.

## 1. Stop the bot on your PC
Two copies of the bot logged in with the same token will fight. Close the PC one first,
and close the Roblox script's sync while you copy the data.

## 2. Upload (run in PowerShell on your PC)
```powershell
cd C:\Users\Celeste\AppData\Local\Volt\workspace
scp -i KEY -r LocalLuck\DiscordBot ubuntu@IP:~/DiscordBot
scp -i KEY -r SpinGame ubuntu@IP:~/SpinGame
```
This copies your players, `settings.json`, `tax.json`, `crime.json` and `botdata.json`.
Your `.env` is inside `DiscordBot`, so it goes too. If a `node_modules` folder is in there,
delete it on the VM first: `rm -rf ~/DiscordBot/node_modules`.

## 3. Set up (run on the VM)
```bash
ssh -i KEY ubuntu@IP
bash ~/DiscordBot/deploy/setup.sh
```
Check that it started: `pm2 logs locallluck` (look for "Logged in as ...").

## 4. Afterwards
- The VM's `~/SpinGame` is now the live copy of your data. Do not run the bot on your PC again.
- Update the bot: re-upload `DiscordBot` (not `data/`) and run `pm2 restart locallluck`.
- Back up the data from your PC any time:
  `scp -i KEY -r ubuntu@IP:~/SpinGame C:\somewhere\SpinGame-backup`

## Using the Roblox script together with the VM
With your PC off, the bot runs on its own. If you want the script to sync with the VM while it
is on, in the Oracle console open the VM's subnet security list and add an ingress rule for TCP
port 3000, run `sudo iptables -I INPUT -p tcp --dport 3000 -j ACCEPT` on the VM, then set the
script's Sync URL to `http://IP:3000` with the token equal to `API_TOKEN`.
The script and the VM then each have their own player files, so for now treat the VM as the
live copy and use the script's sync to push edits.
