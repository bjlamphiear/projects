#!/usr/bin/env python3
"""Add lamphiearfamily.com to the edge Caddy by cloning the photos.lamphiearfamily.com block.

The clone keeps every protection the photos block has (security headers, GeoIP, CrowdSec,
rate limits), points reverse_proxy at the family site, and adds a rate limit for the
site's admin/claim endpoints when the Caddy build has the rate_limit plugin.

Safe by design:
  - backs up the Caddyfile first
  - validates the new config inside the running caddy container
  - if validation fails, puts the original Caddyfile back and does NOT reload
  - writes the file in place, so a single-file bind mount keeps working

Usage (on the server):
  python3 deploy/add-caddy-site.py              # do it
  python3 deploy/add-caddy-site.py --dry-run    # only show the block it would add
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import time

p = argparse.ArgumentParser()
p.add_argument("--caddyfile", default="/home/bl/docker/edge/caddy/Caddyfile")
p.add_argument("--container", default="caddy")
p.add_argument("--template-host", default="photos.lamphiearfamily.com")
p.add_argument("--hosts", default="lamphiearfamily.com, www.lamphiearfamily.com")
p.add_argument("--upstream", default="family-site:3000")
p.add_argument("--dry-run", action="store_true")
args = p.parse_args()


def run(cmd, check=True):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True)
    except FileNotFoundError:
        if check:
            sys.exit(f"{cmd[0]} is not installed here.")
        return subprocess.CompletedProcess(cmd, 127, "", "")
    if check and r.returncode != 0:
        sys.exit(f"Command failed: {' '.join(cmd)}\n{r.stdout}{r.stderr}")
    return r


text = open(args.caddyfile).read()
lines = text.splitlines(keepends=True)
first_host = args.hosts.split(",")[0].strip()

# Already there?
for ln in lines:
    if not ln[:1].isspace() and re.search(r"(^|[\s,])" + re.escape(first_host) + r"([\s,{]|$)", ln) and ln.rstrip().endswith("{"):
        sys.exit(f"The Caddyfile already has a block for {first_host}. Nothing to do.")

# ---- find the template site block (top-level line naming the host and opening a brace) ----
start = None
for i, ln in enumerate(lines):
    if ln[:1].isspace() or ln.lstrip().startswith("#"):
        continue
    names = ln.split("{")[0]
    if re.search(r"(^|[\s,])" + re.escape(args.template_host) + r"([\s,]|$)", names) and "{" in ln:
        start = i
        break
if start is None:
    sys.exit(f"Could not find a site block for {args.template_host} in {args.caddyfile}.")

depth, end = 0, None
for j in range(start, len(lines)):
    code = lines[j].split("#")[0]
    depth += code.count("{") - code.count("}")
    if depth == 0:
        end = j
        break
if end is None:
    sys.exit("Could not find the end of the template block (unbalanced braces).")

block = lines[start : end + 1]

# ---- transform the clone ----
out = [args.hosts + " {\n"]
proxied = False
for ln in block[1:]:
    stripped = ln.lstrip()
    indent = ln[: len(ln) - len(stripped)]
    m = re.match(r"reverse_proxy(\s+@\S+)?\s+([^{\n]*?)(\s*\{)?\s*$", stripped)
    if m and not proxied:
        matcher = m.group(1) or ""
        brace = " {" if m.group(3) else ""
        ln = f"{indent}reverse_proxy{matcher} {args.upstream}{brace}\n"
        proxied = True
    # rate-limit zone names are shared across the whole config, so give the clone its own
    ln = re.sub(r"^(\s*zone\s+)(\S+)(\s*\{)", lambda z: f"{z.group(1)}{z.group(2)}_family{z.group(3)}", ln)
    # Immich-specific upstream headers or paths would not make sense for the family site
    ln = ln.replace(args.template_host, first_host)
    out.append(ln)
if not proxied:
    sys.exit("The template block has no reverse_proxy line to point at the family site.")

has_ratelimit = run(["docker", "exec", args.container, "caddy", "list-modules"], check=False).stdout
added_limit = "http.handlers.rate_limit" in has_ratelimit
if added_limit:
    extra = """
	# Family site: limit admin and square-claim requests
	rate_limit {
		zone family_site_admin {
			match {
				path_regexp ^/api/(admin/|squares/games$|squares/games/[^/]+/(admin|claim)$|coop/eggs)
			}
			key {remote_host}
			events 20
			window 1m
		}
	}
"""
    out.insert(1, extra)
else:
    print("Note: this Caddy build has no rate_limit plugin; relying on the site's own rate limits.")

def render(blk):
    return "\n# ---- Family website (cloned from the " + args.template_host + " block by add-caddy-site.py) ----\n" + "".join(blk)


new_block = render(out)
print(new_block)
if args.dry_run:
    sys.exit(0)

# ---- find the Caddyfile path inside the container ----
mounts = json.loads(run(["docker", "inspect", args.container, "-f", "{{json .Mounts}}"]).stdout)
inside = None
for mt in mounts:
    src, dst = mt.get("Source", ""), mt.get("Destination", "")
    if src == args.caddyfile:
        inside = dst
    elif args.caddyfile.startswith(src.rstrip("/") + "/"):
        inside = dst.rstrip("/") + args.caddyfile[len(src.rstrip("/")) :]
if not inside:
    sys.exit(f"Could not tell where {args.caddyfile} is mounted inside the '{args.container}' container.")

# ---- back up, write in place, validate, reload ----
backup = f"{args.caddyfile}.bak-{time.strftime('%Y%m%d-%H%M%S')}"
shutil.copy2(args.caddyfile, backup)
print(f"Backup: {backup}")

def write_and_validate(blk_text):
    with open(args.caddyfile, "w") as f:  # in place, keeps the inode for single-file mounts
        f.write(text.rstrip("\n") + "\n" + blk_text)
    return run(["docker", "exec", args.container, "caddy", "validate", "--adapter", "caddyfile", "--config", inside], check=False)


v = write_and_validate(new_block)
if v.returncode != 0 and added_limit:
    print("Validation failed with the extra rate limit; trying again without it.\n" + v.stdout + v.stderr)
    out.pop(1)
    new_block = render(out)
    v = write_and_validate(new_block)
if v.returncode != 0:
    with open(args.caddyfile, "w") as f:
        f.write(text)
    sys.exit("Validation FAILED, so the original Caddyfile was put back. Caddy's message:\n" + v.stdout + v.stderr)
print("Validation passed.")

r = run(["docker", "exec", args.container, "caddy", "reload", "--adapter", "caddyfile", "--config", inside], check=False)
if r.returncode != 0:
    with open(args.caddyfile, "w") as f:
        f.write(text)
    run(["docker", "exec", args.container, "caddy", "reload", "--adapter", "caddyfile", "--config", inside], check=False)
    sys.exit("Reload FAILED; the original Caddyfile was put back and reloaded. Caddy's message:\n" + r.stdout + r.stderr)
print(f"Caddy reloaded. {first_host} should get its certificate within a minute.")
