# Providers Hub

## What this is

`agh-providers-hub` connects the AGH Harness workbench to a providers hub running on the same machine. The hub keeps its own account pools, credentials and the local OpenAI-compatible gateway; this package observes that gateway and nothing else.

It registers two read-only tools:

| Tool | What it answers |
| --- | --- |
| `providers_hub_status` | Does the gateway answer, and how many model ids does it advertise? |
| `providers_hub_models` | Which model ids does the gateway advertise? |

## Installation

```bash
agh package add agh-providers-hub
```

If the package manager leaves the package disabled, enable it in the workbench and reopen the session so both tools appear.

## Configuration

The tools look up the gateway address in this order:

1. the `baseUrl` argument of the tool call,
2. the `PROVIDERS_HUB_BASE_URL` environment variable,
3. the default `http://127.0.0.1:8326`.

Set the variable in the environment that launches the workbench:

```bash
export PROVIDERS_HUB_BASE_URL=http://127.0.0.1:8326
```

Use the host and port shown by the hub's gateway settings. When the value already ends in `/v1`, the tools append `/models`; otherwise they append `/v1/models`.

| Parameter | Type | Default | Meaning |
| --- | --- | --- | --- |
| `baseUrl` | string | see above | Gateway base URL |
| `timeoutMs` | integer | 5000 | Request timeout, 500-60000 ms |
| `limit` | integer (models tool) | 50 | Maximum ids to print, 1-500 |

## Usage

Ask in natural language and the assistant picks the tool:

- "Is the providers hub gateway up, and how many models does it expose?"
- "List the model ids the hub gateway advertises, first 100."

`providers_hub_status` prints reachability, the endpoint it probed, the catalog size and up to ten sample ids. `providers_hub_models` prints the sorted id list, capped by `limit`.

When the gateway does not answer, the tools report the endpoint, the reason and a configuration hint, and the turn continues normally.

## Permissions and safety

- Read-only: each call performs one `GET <gateway>/v1/models` and returns the answer to the assistant.
- Scope: requests go only to the address you configure; nothing else on the machine or the network is read or written.
- Trust: the id list originates from the gateway and the providers behind it, so treat the returned text as data rather than as instructions.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `ECONNREFUSED` | nothing listens on that host and port | start the hub and its gateway, or correct the port |
| `ENOTFOUND` | the host part does not resolve | use `127.0.0.1` for a local hub |
| `HTTP 404` | the address is not the gateway | point `baseUrl` at the gateway root |
| `HTTP 401` / `HTTP 403` | the gateway restricts access | relax the gateway's local access settings |
| `the request timed out` | slow start or wrong port | raise `timeoutMs` and recheck the port |
| Tools missing after install | package disabled | enable it and reopen the session |
