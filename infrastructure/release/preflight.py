#!/usr/bin/env python3
"""Verify the resolved Compose plan without printing any environment values."""
import json
import re
import shutil
import socket
import ssl
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit


def require(condition, label):
    if not condition:
        raise ValueError(label)


def configured(env, name, minimum=1):
    value = env.get(name) or ""
    require(len(value.encode()) >= minimum and not value.startswith("replace-with-"), name)
    return value


def tls_connection(hostname, port, label):
    try:
        with socket.create_connection((hostname, port), timeout=5) as conn:
            with ssl.create_default_context().wrap_socket(conn, server_hostname=hostname):
                pass
    except (OSError, ValueError):
        raise ValueError(f"{label} DNS, TCP or TLS") from None
    print(f"{label}: DNS, TCP and TLS verified")


def check_network(config):
    services = config["services"]
    for role in ("postgres", "migrate", "ood", "backend", "worker"):
        require(not services[role].get("ports"), f"{role} must remain private")
    ports = services["frontend"].get("ports", [])
    require(len(ports) == 1 and ports[0].get("host_ip") == "127.0.0.1"
            and ports[0].get("target") == 3001, "Frontend loopback binding")
    require(config.get("networks", {}).get("private", {}).get("internal") is True, "Private network")
    require(any(volume.get("type") == "volume" and volume.get("source") == "pgdata"
                for volume in services["postgres"].get("volumes", [])), "Persistent PostgreSQL volume")
    password = configured(services["postgres"]["environment"], "POSTGRES_PASSWORD", 24)
    require(re.fullmatch(r"[a-zA-Z0-9._~-]+", password), "POSTGRES_PASSWORD must be URI-safe")
    backend = services["backend"]["environment"]
    configured(backend, "SESSION_PROOF_SECRET", 32)
    configured(backend, "ASSISTANT_OOD_TOKEN", 24)
    print("Loopback ingress, internal services, persistent volume and local configuration verified")
    return services


def live(services, domain, cert):
    require(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}", domain), "TLS domain")
    require(Path(cert).is_file(), "Local TLS certificate")
    commands = (["-checkhost", domain], ["-checkend", "86400"])
    for arguments in commands:
        result = subprocess.run(["openssl", "x509", "-in", cert, "-noout", *arguments],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=False, text=True)
        require(result.returncode == 0 and "does NOT match" not in result.stdout, "TLS hostname or expiry")
    try:
        socket.getaddrinfo(domain, 443, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise ValueError("Public DNS resolution for the configured domain") from None
    print("Domain resolves and local TLS certificate covers it for at least 24 hours")
    for role in ("backend", "worker"):
        env = services[role]["environment"]
        require(env.get("VECTOR_REQUIRE_LIVE_AI") == "true", f"{role} live AI required")
        for key in ("AI_API_KEY", "AI_MODEL", "LLM_EMBEDDINGS_MODEL"):
            configured(env, key)
        gateway = urlsplit(configured(env, "AI_API_BASE_URL"))
        require(gateway.scheme == "https" and gateway.hostname and not gateway.username, "Approved HTTPS Gateway URL")
        if role == "worker":
            tls_connection(gateway.hostname, gateway.port or 443, "Gateway")
    email = services["backend"]["environment"]
    require(email.get("AUTH_REGISTRATION_ENABLED") == "true", "AUTH_REGISTRATION_ENABLED")
    configured(email, "AUTH_CHALLENGE_SECRET", 32)
    require(email.get("AUTH_EMAIL_TRANSPORT") == "smtp" and email.get("SMTP_SECURE") == "true", "Approved SMTP over implicit TLS")
    for key in ("SMTP_FROM", "SMTP_USER", "SMTP_PASSWORD"):
        configured(email, key)
    tls_connection(configured(email, "SMTP_HOST"), int(configured(email, "SMTP_PORT")), "SMTP")
    for tool in ("age", "psql", "pg_dump", "pg_restore"):
        require(shutil.which(tool), f"Install {tool} for source access and recovery")


if __name__ == "__main__":
    try:
        mode, *options = sys.argv[1:]
        require((mode == "isolated" and not options) or (mode == "live" and len(options) == 2),
                "Choose isolated or live with the approved domain and certificate path")
        services = check_network(json.load(sys.stdin))
        if mode == "live":
            live(services, *options)
    except (OSError, KeyError, TypeError, ValueError) as error:
        # URL and integer parser errors can contain values from the operator's file.
        if type(error) is ValueError and error.args and not re.search(r"['\"/@]", str(error)):
            raise SystemExit(f"Preflight failed: {error}") from None
        raise SystemExit("Preflight failed while validating protected configuration.") from None
