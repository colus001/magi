# Self-hosting

For one person, use [local startup](../README.md#local-startup). It needs no
Firebase, PostgreSQL, Expo account or hosted Magi service. Keep the default
loopback binding. Use an authenticated proxy or restricted private network for
[other devices](../README.md#personal-self-hosting-tailscale-lan-or-reverse-proxy).

For separate accounts, use [Cloud setup](../README.md#single-vm-cloud-startup).
Use your own DNS name, TLS, Firebase project and service account. Configure
the exact public origin, authorized Firebase domains, a random database password
and a separate 32-byte credential encryption key. Keep the key stable and back it
up separately. Never use the example values or commit `deploy/cloud.env`.

```sh
cp deploy/cloud.env.example deploy/cloud.env
chmod 600 deploy/cloud.env
# Fill in deploy/cloud.env. Keep the service account outside the checkout.
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml config --quiet
docker compose --env-file deploy/cloud.env -f compose.cloud.yaml up -d --build
curl --fail http://127.0.0.1:4124/api/health
```

The compose stack binds the API to loopback. Proxy requests through your
configured HTTPS origin with streaming enabled. Keep PostgreSQL private. Check
storage limits, outbound request policy, sign-in, backup and restore before use.
Avoid printing resolved Compose config in CI. For a modified deployment, follow
the [source offer checklist](licensing.md).
