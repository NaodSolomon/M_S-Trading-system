# Receipt processor on OVHcloud VPS-1 (Ubuntu, Docker)

**Do not run any of this without separate written authorization from the owner.** Nothing here has been run
against a real server. **Status (MC-INTEGRATION-007C, 2026-12-15):** the client has purchased the VPS. Nobody on the
development side has had access to it, so its specification (expected: VPS-1, 2 vCores, 4 GB RAM, 40 GB, Ubuntu,
x86-64) is **not verified**. Check it first with `nproc`, `free -h`, `df -h /`, `uname -m` and `lsb_release -a`, and
compare the result with §9. Do not upgrade or buy anything else: the measured need fits VPS-1 (§9). Never paste a secret into chat, into
a file in the repository or into a command line that gets logged. Placeholders: `<VPS_IP>`, `<WORKER_URL>`,
`<VERSION>`, `<HC_UUID>`.

What this server does: it runs **one container**, the receipt processor. The container polls the Worker over HTTPS
(about every 2 seconds when idle), downloads a receipt, reads it, and posts the result back. **No inbound application
port is opened.** The only inbound port is SSH (22). The server keeps no data that matters: receipts are held in
memory only. The only secret on it is `processor.env` (the processor token, which is also in the owner's password
manager).

Overall deployment order and the Worker side: `docs/runbooks/production-deployment.md`. Prices and the budget check:
`docs/research/production-hosting-cost-analysis.md` §7.

## 1. Ordering checklist

The VPS is already purchased. Keep this section for checking the order, and for ordering a replacement server (§14).

Prices were checked on 2026-12-14 in OVHcloud's public order catalogue for the World site (subsidiary `WE`, USD) and
on https://www.ovhcloud.com/en/vps/. **The checkout total is what counts.** Check it before paying.

| Choose | Value | Why |
|---|---|---|
| Website | https://www.ovhcloud.com/en/ (World, USD) | OVHcloud's residential-country list includes Ethiopia, billed by the `WE` subsidiary in USD. The `IE`/`FR` sites (EUR) are also listed for Ethiopia. |
| Product | **VPS-1**: 2 vCores, 4 GB RAM, 40 GB NVMe, 500 Mbit/s, unlimited traffic, 1 IPv4 + IPv6, anti-DDoS | 4 GB is well above the measured need (§9). |
| Billing | **No commitment (monthly): $5.35/month** | 6-month upfront ($5.08/month, $30.48 at once) and 12-month upfront ($4.54/month, $54.48 at once) are cheaper per month but paid in advance. 12 months exceeds the 45 USD three-month budget on its own. |
| Location | A European datacentre: Gravelines (GRA), Strasbourg (SBG), Roubaix (RBX), Frankfurt (DE), London (UK) or Warsaw (WAW) | The Worker is reached through Cloudflare's network, so the exact site hardly matters. Avoid Singapore and Sydney: the "unlimited traffic" note excludes Asia-Pacific datacentres. Avoid the "Local Zone" variant (VPS-1 LZ, $6.54). |
| Operating system | **Ubuntu 24.04** (plain distribution, not "with application") | LTS release supported by Docker's apt repository. |
| Automated backup | **Standard** ($0.50/month) | The catalogue lists the backup option as mandatory. The marketing page says a daily backup is "included". Budget $0.50 until the checkout shows otherwise. |

Do **not** buy:
- Premium automated backup ($1.40/month) or Snapshot ($0.40/month). The server holds no data, and you rebuild it from
  this runbook.
- Additional disks, cPanel, Plesk, Windows, extra IPs.
- A domain at OVHcloud. The email domain goes in Cloudflare Registrar (see the cost analysis).
- A longer commitment until the first three months have gone well.

Account and payment:
- Payment methods on the World site: Visa, Mastercard, Maestro, PayPal, or OVHcloud prepaid credit
  (https://www.ovhcloud.com/en/terms-and-conditions/payment/). OVHcloud takes a small check amount when a card is
  added (https://docs.ovhcloud.com/en/guides/account-and-service-management/managing-billing-payments-and-services/manage-payment-methods).
- An order can stop at **"Awaiting documents"**. OVHcloud then emails a request for supporting documents
  (https://docs.ovhcloud.com/en/guides/account-and-service-management/managing-billing-payments-and-services/ovh-orders).
  OVHcloud US lists a photo ID, a photo of the card showing the holder name and last four digits, and a selfie with
  the ID, sent within about 48 hours
  (https://support.us.ovhcloud.com/hc/en-us/articles/29332308749587-OVHcloud-order-validation-FAQ). Whether the World
  site asks for the same is **not verified**. Use a card or PayPal account in the account holder's own name.
- Turn on two-factor authentication for the OVHcloud account straight after creating it.

## 2. First login

The delivery email gives the server's IPv4 address and the user name (`ubuntu` on Ubuntu). It also has a secure link
to a temporary password. Root login is disabled by default
(https://docs.ovhcloud.com/en/guides/bare-metal-cloud/virtual-private-servers/starting-with-a-vps).

From Windows PowerShell on the owner's PC:

```powershell
ssh ubuntu@<VPS_IP>
```

You are asked to change the temporary password, and then the session closes. Log in again with the new password.

If you ever lock yourself out, the OVHcloud Control Panel has a KVM console and a rescue mode for the VPS.

## 3. SSH key (owner's PC)

```powershell
ssh-keygen -t ed25519 -C "ms-trading-vps"          # accept the default path; set a passphrase
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh ubuntu@<VPS_IP> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
ssh ubuntu@<VPS_IP>                                  # must log in without the password now
```

Back up the private key (`id_ed25519`) the same way as the other secrets.

## 4. Administrator user

On the server, as `ubuntu`:

```bash
sudo adduser msadmin                       # set a strong password (used for sudo, never for SSH)
sudo usermod -aG sudo msadmin
sudo install -d -m 700 -o msadmin -g msadmin /home/msadmin/.ssh
sudo install -m 600 -o msadmin -g msadmin ~/.ssh/authorized_keys /home/msadmin/.ssh/authorized_keys
```

In a **new** PowerShell window, check `ssh msadmin@<VPS_IP>` and then `sudo whoami` (prints `root`). Keep the first
window open until section 5 is done.

## 5. Turn off root and password SSH login

Ubuntu reads `/etc/ssh/sshd_config.d/*.conf` in name order, and the first value set wins. The cloud image may ship a
`50-cloud-init.conf` that turns password login on. That is why this file starts with `00-`:

```bash
sudo tee /etc/ssh/sshd_config.d/00-hardening.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowUsers msadmin
EOF
sudo sshd -t && sudo systemctl restart ssh
sudo sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|allowusers)'
```

Expected: `permitrootlogin no`, `passwordauthentication no`, `kbdinteractiveauthentication no`, `allowusers msadmin`.
From the owner's PC, both of these must be refused with `Permission denied (publickey)`:

```powershell
ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password msadmin@<VPS_IP>
ssh ubuntu@<VPS_IP>
```

## 6. Firewall (ufw)

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing          # outbound HTTPS to the Worker, apt and Docker downloads
sudo ufw limit OpenSSH                   # allow SSH (22/tcp), rate-limited
sudo ufw enable
sudo ufw status verbose
```

Expected: `Default: deny (incoming), allow (outgoing)`, with only `22/tcp (OpenSSH) LIMIT IN` (IPv4 and v6).
ufw still answers ping by default. Leave that on: OVHcloud's server monitoring uses it.

**Docker and ufw:** a port that a container publishes bypasses ufw rules (https://docs.docker.com/engine/install/ubuntu/).
`compose.yaml` publishes **no** port, and it must stay that way. The health endpoint listens on 127.0.0.1 inside the
container only. After §10, check:

```bash
sudo ss -tlnp                                  # only sshd on :22 (and systemd-resolved on 127.0.0.53/54)
sudo docker ps --format '{{.Names}} {{.Ports}}'  # the Ports column is empty
```

## 7. Automatic security updates

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades
sudo tee /etc/apt/apt.conf.d/20auto-upgrades >/dev/null <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
# Reboot by itself when an update needs it, at 00:30 UTC (03:30 Addis), a quiet hour.
sudo tee /etc/apt/apt.conf.d/52ms-trading-reboot >/dev/null <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "00:30";
EOF
sudo unattended-upgrade --dry-run --debug 2>&1 | tail -5
```

A reboot takes the processor away for about a minute. A receipt in progress times out after 3 minutes, and the
customer is told to try again or type the details. Unattended upgrades install Ubuntu security updates only. Docker's
own packages come from Docker's repository, so update them by hand each month: `sudo apt update && sudo apt upgrade`.

## 8. Docker Engine and the compose plugin (Docker's official apt repository)

From https://docs.docker.com/engine/install/ubuntu/ (checked 2026-12-14; Ubuntu 24.04 and 26.04 are supported):

```bash
sudo apt update
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo docker run --rm hello-world
sudo docker compose version
systemctl is-enabled docker            # enabled: Docker, and so the container, start after a reboot
```

This runbook runs Docker with `sudo`. Do not add `msadmin` to the `docker` group: that group is equivalent to root.

## 9. Memory and OCR engine: VPS-1 fits

Measured in MC-INTEGRATION-007C in a container limited to 2 vCPU and 4 GB, on the laptop, not on the VPS
(`docs/evidence/mc-integration-007c/container/README.md`), on 20 hard synthetic receipts:

| OCR engine | Image | Automatic references | Peak memory | Peak processes | Receipts per minute |
|---|---|---|---|---|---|
| tesseract | default (523 MB) | 12/20 | 266 MiB | 14 | 55 |
| **hybrid** (recommended) | `--target paddle` (2.69 GB) | 19/20 | 726 MiB | 38 | 23 |
| paddle | `--target paddle` | 19/20 | 795 MiB | 38 | 14 |

VPS-1 has **4 GB** and 40 GB of disk, so both images fit.
- **Hybrid (recommended):** `compose.yaml` **plus** `compose.hybrid.yaml`, which sets `OCR_ENGINE=hybrid`,
  `mem_limit: 2g`, `cpus: 2.0` and `pids_limit: 128`.
- **Tesseract only (rollback):** `compose.yaml` **unchanged**: `mem_limit: 1g`, `cpus: 1.0`.
- Run **one** processor. A second reader gave no extra throughput on 2 vCPUs.
- Leave `RECEIPT_RECYCLE_MB` **unset** in `processor.env`, so the image default of 450 applies.
- Do **not** use the 1 GB settings (`mem_limit: 768m`, `RECEIPT_RECYCLE_MB=350`, swap). Those are only for a 1 GB
  server (see §15). No swap is needed.

## 10. Install the receipt processor

The server gets a **release archive**, not a Git checkout, so no Git credentials live on it. Layout:

```
/opt/ms-trading/shared/.env            RECEIPT_WORKER_URL (not secret)
/opt/ms-trading/shared/processor.env   RECEIPT_PROCESSOR_TOKEN (secret, mode 600, root only)
/opt/ms-trading/releases/<VERSION>/    one unpacked archive per version
/opt/ms-trading/current -> releases/<VERSION>
```

On the owner's PC, in the repository (use a tag or commit that the owner approved for release):

```powershell
git archive --format=tar.gz --output ms-trading-<VERSION>.tar.gz <tag-or-commit>
scp ms-trading-<VERSION>.tar.gz msadmin@<VPS_IP>:~
```

On the server, once:

```bash
sudo install -d -m 755 /opt/ms-trading/shared /opt/ms-trading/releases
echo 'RECEIPT_WORKER_URL=<WORKER_URL>' | sudo tee /opt/ms-trading/shared/.env    # e.g. https://ms-trading-enrollment.<account>.workers.dev
sudo install -m 600 -o root -g root /dev/null /opt/ms-trading/shared/processor.env
sudo nano /opt/ms-trading/shared/processor.env    # one line: RECEIPT_PROCESSOR_TOKEN=<same value as the Worker secret>
sudo ls -l /opt/ms-trading/shared/processor.env   # -rw------- 1 root root
```

Type or paste the token into the editor, never into the command line: commands are kept in the shell history. The
processor refuses a token shorter than 32 characters, and it refuses any URL that is not `https://`.

Then install the version (the same steps are used for every later update, see §13):

```bash
V=<VERSION>
sudo install -d /opt/ms-trading/releases/$V
sudo tar -xzf ~/ms-trading-$V.tar.gz -C /opt/ms-trading/releases/$V
sudo ln -s /opt/ms-trading/shared/.env           /opt/ms-trading/releases/$V/deploy/receipt-processor/.env
sudo ln -s /opt/ms-trading/shared/processor.env  /opt/ms-trading/releases/$V/deploy/receipt-processor/processor.env
cd /opt/ms-trading/releases/$V
# Hybrid OCR (recommended, §9). The build downloads nothing at runtime; it checks the PaddleOCR models against
# services/receipt-processor/paddle/models.lock.json and fails if they differ.
sudo docker build -f services/receipt-processor/Dockerfile --target paddle -t ms-trading/receipt-processor:$V .
sudo docker tag ms-trading/receipt-processor:$V ms-trading/receipt-processor:local   # the tag compose.yaml runs
sudo docker compose -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.hybrid.yaml up -d --no-build --force-recreate
# Tesseract only (rollback): build without --target paddle, and leave out the -f …compose.hybrid.yaml part.
sudo ln -sfn /opt/ms-trading/releases/$V /opt/ms-trading/current
```

Check:

```bash
cd /opt/ms-trading/current
sudo docker compose -f deploy/receipt-processor/compose.yaml ps            # STATUS: Up … (healthy): about 20 s for Tesseract only, up to about 60 s for the paddle image
sudo docker compose -f deploy/receipt-processor/compose.yaml logs --tail 20
```

The log shows `receipt processor polling https://…`. It never prints the token or receipt contents. On the dashboard
Operations page, **Receipt reader** should show "Recent contact".

Before the first production build, pin the base image by digest (see the header of
`services/receipt-processor/Dockerfile`). That is a code change, made and committed in the repository, not on the
server.

## 11. Restart policy

- `restart: unless-stopped`, together with Docker being enabled at boot, brings the container back after a crash or a
  reboot. Test once: `sudo reboot`, then run the `ps` command above.
- While the Worker cannot be reached, the processor **keeps running** and retries every 4 seconds (fixed, MC-INTEGRATION-006B).
  It does not give up.
- When the Worker rejects its token (401 or 403), the processor **stops polling but stays up**, so there is no restart
  loop. `/ready` answers 503 with `lastFailureCategory: auth_rejected`, and the log says `token rejected`. Fix
  `processor.env`, then run the same `up -d --no-build --force-recreate` command as in §10.
- Docker does **not** restart a container just because it is `unhealthy`. The health status is for monitoring. The
  restart happens when the process exits.
- Stopping sends SIGTERM and waits up to 75 s (`stop_grace_period`), so a receipt in progress finishes first.

## 12. Health monitoring

What exists today:

| Signal | Where | What it proves |
|---|---|---|
| Docker health check (every 30 s) | `docker compose ps` → `healthy` / `unhealthy` | The process is alive and its local health server answers. It does **not** prove that polls succeed. |
| `/health` JSON inside the container | command below | `lastPollOk` (time of the last successful poll), `processed`, `failed`, `busy` |
| Dashboard Operations → **Receipt reader** | Worker side | "Last poll …" and the number of receipts waiting. Shows "Not polling" once no poll has arrived for 2 minutes. This is the most reliable signal, but someone has to look at it. |
| Logs | `docker compose logs` | Poll failures with the reason (`token rejected`, `Worker unreachable`, HTTP status) |

```bash
cd /opt/ms-trading/current
sudo docker compose -f deploy/receipt-processor/compose.yaml exec receipt-processor \
  node -e "fetch('http://127.0.0.1:8790/health').then(r=>r.text()).then(console.log)"
```

What is **missing**: nothing pushes an alert when the processor stops. Two ways to add one:

1. **No code change (recommended now):** a healthchecks.io check (free Hobbyist plan) plus a cron job on the server.
   The cron job pings only if the last successful poll was less than 3 minutes ago. One receipt can take up to about
   65 s, during which `lastPollOk` does not move. healthchecks.io emails the owner when the pings stop. Create a check
   with a 5-minute period and a 10-minute grace, then:

   ```bash
   sudo tee /etc/cron.d/receipt-heartbeat >/dev/null <<'EOF'
   */5 * * * * root docker exec receipt-processor-receipt-processor-1 node -e "fetch('http://127.0.0.1:8790/health').then(r=>r.json()).then(s=>process.exit(s.lastPollOk&&Date.now()-Date.parse(s.lastPollOk)<180000?0:1),()=>process.exit(1))" && curl -fsS -m 10 --retry 3 https://hc-ping.com/<HC_UUID> >/dev/null
   EOF
   ```

   `receipt-processor-receipt-processor-1` is the name compose gives the container (project `receipt-processor`,
   which is the folder name). Confirm it with `sudo docker ps`. The ping URL is not a password, but keep it out of the
   repository.
2. **Would need code:** a Worker cron that tells admins in Telegram when the dashboard's "Not polling" state lasts
   more than a few minutes. Not implemented.

Also put an UptimeRobot monitor on the Worker's `/health` (see the production runbook). That watches the other end.

### Outbound HTTPS check

```bash
curl -sS -o /dev/null -w '%{http_code}\n' <WORKER_URL>/health        # 200 from the server itself
cd /opt/ms-trading/current
sudo docker compose -f deploy/receipt-processor/compose.yaml exec receipt-processor \
  node -e "fetch(process.argv[1]+'/health').then(r=>console.log(r.status),e=>console.log('failed',e.cause?.code||e.name))" <WORKER_URL>
```

If the server gets 200 but the container does not, look at Docker networking or DNS. If neither does, check
`sudo ufw status` (outgoing must be `allow`) and the OVHcloud network status.

## 13. Logs, resources and updates

**Log rotation** is already set in `compose.yaml`: `json-file`, 10 MB × 3 files, so at most about 30 MB. Read the logs
with `sudo docker compose -f deploy/receipt-processor/compose.yaml logs --tail 50 -f`. The system journal has its own
limits; check it with `journalctl --disk-usage`.

**Resources:**

```bash
sudo docker stats --no-stream        # MEM USAGE / LIMIT under 1GiB; CPU near 0% when idle, about 100% while reading
free -h                              # VPS-1: about 3.5 GB available when idle
df -h /                              # 40 GB disk; each image is about 523 MB
sudo docker system df
uptime                               # load average; above 2 for a long time means 2 vCores are not enough
```

**Update to a new version:** copy the new archive (§10, owner's PC), then run the same install block with the new
`V`. The previous image and release folder stay in place for rollback. Then check `ps`, the logs and the dashboard.
Keep the last three versions and remove older ones:

```bash
sudo docker image ls ms-trading/receipt-processor
sudo docker image rm ms-trading/receipt-processor:<OLD_VERSION> && sudo rm -rf /opt/ms-trading/releases/<OLD_VERSION>
```

**Roll back to the previous version** (no rebuild):

```bash
P=<PREVIOUS_VERSION>
sudo docker tag ms-trading/receipt-processor:$P ms-trading/receipt-processor:local
cd /opt/ms-trading/releases/$P
sudo docker compose -f deploy/receipt-processor/compose.yaml up -d --no-build --force-recreate   # add -f deploy/receipt-processor/compose.hybrid.yaml if that version ran hybrid
sudo ln -sfn /opt/ms-trading/releases/$P /opt/ms-trading/current
```

## 14. Replacing the server

Use this when the VPS is lost, compromised, being moved, or being upgraded to a fresh OS. It takes about an hour.
Nothing has to be restored.

1. If a compromise is possible, **rotate the token first**. Generate a new value. On the owner's PC, run
   `npx wrangler secret put RECEIPT_PROCESSOR_TOKEN --config wrangler.production.jsonc`. The old server's polls then
   fail with 401 and its container stops.
2. Order a new VPS-1 (§1) and follow §2–§8.
3. Install the **same** version as the old server (§10), with the token from the password manager.
4. Check the new server is `healthy` and the dashboard shows "Recent contact". Two processors running at the same time
   are safe: only one of them can win a lease (tested in MC-OVERNIGHT-002, SEC-06a).
5. Stop the old processor, if it is still reachable:
   `sudo docker compose -f /opt/ms-trading/current/deploy/receipt-processor/compose.yaml down`.
6. Cancel the old VPS in the OVHcloud Control Panel. Without a commitment it ends at the end of the paid month. Update
   the healthchecks.io cron (§12) on the new server, and the `<VPS_IP>` in your notes.

While no processor is running, receipts wait in the queue. After 3 minutes, customers are told to try again or type
the details. Nothing is lost.

## 15. Only on a 1 GB server (not VPS-1)

If you ever run the processor on a 1 GB machine: set `mem_limit: 768m` in `compose.yaml` and add
`RECEIPT_RECYCLE_MB=350` to `processor.env`. Then add 1 GB of swap:

```bash
sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
```

## Container verification

The image was built from `services/receipt-processor/Dockerfile` (linux/amd64, the same architecture as VPS-1) and
smoke-tested locally in MC-INTEGRATION-006A. The test ran the hardening flags from `compose.yaml` and two synthetic
receipts, and covered the health check, graceful stop, the wrong-token restart loop, and a log check for secrets.
Results and limits: `docs/evidence/mc-integration-006a/container/README.md`. It has not been run on a real VPS-1.

MC-INTEGRATION-007C rebuilt both images (Tesseract-only and `--target paddle`) and ran them under 2 vCPU / 4 GB with the
same hardening. That run found and fixed MC-OCR-001: PaddleOCR failed in the Linux container while oneDNN was on. The
hybrid processor was healthy against an isolated local Worker. Results:
`docs/evidence/mc-integration-007c/container/README.md`. Still not run on the real VPS.

## 16. MC-INTEGRATION-007D: staging processor and managed OCR

Not executed: no VPS access was authorized, and the real vCPU/RAM are still unverified. Everything in §1–15 still applies.

**Separate staging and production.** Each environment has its own env file, its own compose project and its own secrets: the processor token matches that environment's Worker secret, and the Mistral key is a different key per environment.

```bash
cd ~/masterclass-enrollment
cp deploy/receipt-processor/processor.env.example deploy/receipt-processor/processor.staging.env
chmod 600 deploy/receipt-processor/processor.staging.env
nano deploy/receipt-processor/processor.staging.env     # staging RECEIPT_PROCESSOR_TOKEN; managed OCR lines stay commented until authorized
PROCESSOR_ENV_FILE=processor.staging.env RECEIPT_WORKER_URL=https://ms-trading-enrollment-staging.<subdomain>.workers.dev \
  docker compose -p ms-receipts-staging -f deploy/receipt-processor/compose.yaml -f deploy/receipt-processor/compose.hybrid.yaml up -d --no-build
```

The staging Worker must have `RECEIPT_PROCESSOR_TOKEN` set as a secret (a staging value) for its receipt routes to answer; otherwise the processor logs `routes_off (404)` and retries every 4 s.

**Managed OCR on the VPS** (only after the privacy checkpoint, `docs/runbooks/mistral-ocr-acceptance.md` §7):

1. Uncomment `MANAGED_OCR=mistral` and `MISTRAL_API_KEY=` in that environment's env file and keep its limits.
2. Recreate: re-run the same `docker compose ... up -d`.
3. It needs only outbound HTTPS to `api.mistral.ai` (ufw already allows outgoing). No port is opened.
4. Memory: the managed path adds about 30 MB at most per job in the parent (base64 of a 10 MB file). Keep `mem_limit` as in §9 for the local fallback.

**Monitoring.**

```bash
docker compose -p ms-receipts-staging logs --since 1h | grep -E 'receipt route|managed OCR'
docker compose -p ms-receipts-staging exec receipt-processor node -e "fetch('http://127.0.0.1:8790/health').then(r=>r.json()).then(h=>console.log(JSON.stringify(h.managedOcr)))"
```

- Log lines: `receipt route: managed | native | local_fallback`, `managed OCR failed: <category>`. No values are logged.
- In `/health`, `managedOcr.managed.disabled` set to `auth`, `billing` or `model_unavailable` means managed OCR has stopped itself and local OCR is reading.

**Restart and rollback.**

- A restart resets the request and spend counters; the provider-side spending limit in the Mistral console is the real cap.
- Roll back managed OCR by setting `MANAGED_OCR=off` and recreating the container.
- Roll back the code by checking out the previous commit, rebuilding and recreating. The Worker is unaffected either way, because the result format is unchanged.

## 17. MC-INTEGRATION-007E: Mistral-first, durable limits, state volume

Not executed: there is still no VPS access. With `MANAGED_OCR=mistral`, every receipt goes to Mistral first (D-85); local OCR handles fallback and recovery.

**State volume.** `compose.yaml` mounts the named volume `receipt-state` at `/var/lib/receipt-processor` and sets `MANAGED_OCR_STATE_DIR` there.

- Docker prefixes the volume with the compose project, so `-p ms-receipts-staging` and `-p ms-receipts-production` never share usage counters or cache.
- Set `MANAGED_OCR_ENVIRONMENT=staging` or `production` in the matching env file. The processor refuses to start with managed OCR on but no environment.

```bash
# operator commands inside the running container (no key needed or printed)
docker compose -p ms-receipts-staging exec receipt-processor node services/receipt-processor/managed-admin.mjs status
docker compose -p ms-receipts-staging exec receipt-processor node services/receipt-processor/managed-admin.mjs disable   # Mistral off at the next job
docker compose -p ms-receipts-staging exec receipt-processor node services/receipt-processor/managed-admin.mjs enable
# backup (processor stopped, so the SQLite files are consistent)
docker compose -p ms-receipts-staging stop receipt-processor
docker run --rm -v ms-receipts-staging_receipt-state:/s:ro -v "$PWD":/b alpine tar czf /b/receipt-state-$(date +%F).tgz -C /s .
docker compose -p ms-receipts-staging start receipt-processor
```

- **Losing the volume** loses the counters (limits start from zero) and the cache. It loses no payment data: payments live in D1. The backup above contains the ledger **and** the `managed-ocr-<env>.initialized` marker; restore both together.
- **Since 007F (D-91):** if the ledger file alone is lost, corrupt or locked at start-up, the processor logs `MANAGED OCR OFF: state_lost` (or `state_corrupt`, `state_unavailable`), `/health` shows `managedOcr.enabled: false` with that reason, and every receipt is read locally. It does not create a fresh budget. Fix: restore the backup; or, after reconciling usage in the Mistral console:

```bash
docker compose -p ms-receipts-staging exec receipt-processor node services/receipt-processor/managed-admin.mjs reinit --confirm-state-loss
docker compose -p ms-receipts-staging restart receipt-processor
```
  (`reinit` works only when the ledger file is really gone; a corrupt file must be moved aside or restored first.) Only the loss of the whole volume, marker included, still looks like a first start.
- **Reconcile monthly:** compare `status` (`usage.month`) with the Mistral console. `staleReservations` above 0 means attempts that never got an answer (crash or timeout), which may or may not have been billed.

**Resources.** For local-only operation use the 007E container figures (`docs/evidence/mc-integration-007e/container/README.md`): they are a proxy under `--cpus 2 --memory 4g`, not VPS measurements. The Mistral path adds little memory. Keep the hybrid `mem_limit` (2g), because quality recovery and fallback run the local engines.
