import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


directory = Path(__file__).resolve().parent


def run(arguments, timeout=25):
    return subprocess.run(arguments, check=True, capture_output=True, text=True, timeout=timeout).stdout


def dns_answers(name, kind):
    output = run(["dig", "+short", "+time=3", "+tries=1", name, kind], timeout=5)
    return {line.lower().rstrip(".") for line in output.splitlines() if line and not line.startswith(";")}


def record_matches(record):
    return dns_answers(record["name"], record["type"]) == {record["value"].lower().rstrip(".")}


def ready_at(host, path="/", api=False):
    address = f"https://{host}{path}"
    try:
        request = Request(address, headers={"User-Agent": "Forms4Web launch verification/1.0"})
        with urlopen(request, timeout=10) as response:
            current = urlsplit(response.geturl())
            if response.status != 200 or current.scheme != "https" or current.hostname != host:
                return False
            return not api or json.loads(response.read(1024)) == {"ok": True}
    except (URLError, TimeoutError, ValueError):
        return False


def main(public):
    outputs = json.loads(run(["terraform", f"-chdir={directory}", "output", "-json"]))
    records = outputs["dns_records"]["value"]
    site = next(record for record in records if record["type"] == "A")
    domain = site["name"]
    expected_ns = {server.lower().rstrip(".") for server in outputs["domain_nameservers"]["value"]}
    env = re.match(r"^arn:aws:secretsmanager:([a-z0-9-]+):([0-9]{12}):secret:",
                   outputs["postgres_master_secret_arn"]["value"])
    if not env:
        raise ValueError("Could not identify the personal AWS deployment from Terraform.")
    aws = ["aws", "--profile", "personal", "--region", env[1], "--output", "json"]
    account = json.loads(run([*aws, "sts", "get-caller-identity", "--query", "Account"]))
    if account != env[2]:
        raise ValueError("The personal AWS account does not match Terraform.")

    ses = json.loads(run([*aws, "sesv2", "get-email-identity", "--email-identity", domain]))
    dkim_suffix = f"._domainkey.{domain.lower().rstrip('.')}"
    dkim = [record for record in records if record["type"] == "CNAME"
            and record["name"].lower().rstrip(".").endswith(dkim_suffix)]
    checks = {
        "Route 53 nameservers": bool(expected_ns) and dns_answers(domain, "NS") == expected_ns,
        "Website A record": record_matches(site),
        "SES DKIM records": bool(dkim) and all(record_matches(record) for record in dkim),
        "SES domain verification": ses["VerifiedForSendingStatus"] and ses["DkimAttributes"]["Status"] == "SUCCESS",
    }
    for record in records:
        if record != site and record not in dkim:
            checks[f"{record['name']} {record['type']} record"] = record_matches(record)
    if public:
        configured_names = {record["name"] for record in records}
        api_host = f"api.{domain}"
        checks["Website HTTPS"] = ready_at(domain)
        checks["Public API readiness"] = ready_at(api_host if api_host in configured_names else domain, "/api/health", api=True)
        for subdomain, path in (("app", "/app/login"), ("docs", "/"), ("status", "/")):
            host = f"{subdomain}.{domain}"
            if host in configured_names:
                checks[f"{host} HTTPS"] = ready_at(host, path)
    for label, ready in checks.items():
        print(f"{'PASS' if ready else 'PENDING'} {label}")
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Check Forms4Web DNS, SES and public readiness.")
    parser.add_argument("--public", action="store_true", help="Also verify HTTPS after enabling public ingress.")
    arguments = parser.parse_args()
    try:
        sys.exit(main(arguments.public))
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, StopIteration) as error:
        if isinstance(error, (subprocess.CalledProcessError, subprocess.TimeoutExpired)):
            message = f"{error.cmd[0]} failed or timed out."
        else:
            message = str(error)
        print(f"Launch check could not finish. {message}", file=sys.stderr)
        sys.exit(2)
