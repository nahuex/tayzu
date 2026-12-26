# Webhooks

For who receives the requests of a workflow.

## What arrives

An `https` request to port 443, with the method, the headers and the body of the
[definition](definition.md#nodes). Tayzu adds these:

| Header              | What it is                                          |
| ------------------- | --------------------------------------------------- |
| `webhook-id`        | The id of this step of the run                      |
| `webhook-timestamp` | When it was sent, in seconds since 1970             |
| `webhook-signature` | The signature. Only when the organization has a key |
| `traceparent`       | The trace of the run, with the format of W3C        |
| `user-agent`        | `Tayzu`                                             |

It is sent at most once, and Tayzu follows no redirect. The receiver needs a public
address and a certificate that a browser would accept.

## Check the signature

Anybody can send a request to a public address. **Check the signature before you do
anything.** An administrator makes the key in "Settings", "Workflow secrets", and sees it
once. Until then, the requests go without a signature.

The format is the one of [Standard Webhooks](https://www.standardwebhooks.com), and there
are libraries of it for many languages. By hand:

1. Take off `whsec_` from the key, and decode the rest from base64.
2. Join `webhook-id`, `webhook-timestamp` and the body **as it arrived, before you read it
   as JSON**, with a dot between them.
3. Calculate HMAC-SHA256 of that with the key, in base64. It must be the same as what
   follows `v1,`. Compare in constant time.
4. Refuse a timestamp that is more than 5 minutes away from now, and an id that you
   already had.

Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function isFromTayzu(headers, body, key) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const secret = Buffer.from(key.replace('whsec_', ''), 'base64');
  const expected = createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`).digest();
  return (headers['webhook-signature'] ?? '').split(' ').some((part) => {
    const [version, value = ''] = part.split(',');
    const received = Buffer.from(value, 'base64');
    return (
      version === 'v1' && received.length === expected.length && timingSafeEqual(received, expected)
    );
  });
}
```

Python:

```python
import base64, hashlib, hmac, time


def is_from_tayzu(headers, body: bytes, key: str) -> bool:
    message_id = headers.get("webhook-id", "")
    timestamp = headers.get("webhook-timestamp", "")
    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > 300:
        return False
    secret = base64.b64decode(key.removeprefix("whsec_"))
    message = f"{message_id}.{timestamp}.".encode() + body
    expected = "v1," + base64.b64encode(hmac.new(secret, message, hashlib.sha256).digest()).decode()
    return any(
        hmac.compare_digest(expected.encode(), part.encode())
        for part in headers.get("webhook-signature", "").split(" ")
    )
```

A shell, for a job of a CI that got the three headers and the body:

```sh
key="$(printf %s "${WEBHOOK_KEY#whsec_}" | base64 -d | od -An -v -tx1 | tr -d ' \n')"
expected="$(printf '%s.%s.%s' "$WEBHOOK_ID" "$WEBHOOK_TIMESTAMP" "$BODY" |
  openssl dgst -sha256 -mac HMAC -macopt "hexkey:$key" -binary | base64)"
[ "v1,$expected" = "$WEBHOOK_SIGNATURE" ]
```

The shell example does not compare in constant time and shows the key to who can list the
processes of that machine. Use a library where you can.

**To change the key**, make a new one in the same page. The old one stops at once, so
change the receiver in the same moment, or let it accept both while you do it.

## Report the end

With `"synchronized": false` the run waits. Send the receiver these two values, in the body
or in a header:

```json
{
  "callbackUrl": "{{ .workflowNodeRun.callbackUrl }}",
  "callbackToken": "{{ .workflowNodeRun.callbackToken }}"
}
```

Answer with any status from 200 to 299 in 5 seconds, do the work, and then:

```sh
curl --request POST "$CALLBACK_URL" \
  --header "authorization: Bearer $CALLBACK_TOKEN" \
  --header 'content-type: application/json' \
  --data '{"status": "SUCCESS", "output": {"url": "https://git.example.com/new-service"}}'
```

`status` is `SUCCESS` or `FAILED`. The next nodes read `output` in
`.outputs.<node>.report`. **The token is a secret**: with it, anybody can say how that step
ended. It is good for one step and one report.

| Answer | What it means                                           |
| ------ | ------------------------------------------------------- |
| `202`  | It was stored, and the run continues                    |
| `400`  | The body is not a report                                |
| `401`  | The token is wrong, or it expired                       |
| `409`  | It is late: the step ended, or somebody reported before |
| `413`  | It has more than 256 KiB                                |
| `415`  | It is not `application/json`                            |
| `429`  | Too many reports from that address in a minute          |

## Secrets

"Settings", "Workflow secrets", only for administrators. A secret has from 8 characters to 8
KiB. A webhook uses it with `{{ .secrets.NAME }}` in its path, its headers or its body.

- Nobody can read it again, not even an administrator. To change it, write another value.
- One that a workflow uses cannot be deleted.
- If the answer or the report has the value, Tayzu stores `***` in its place. It looks for the
  value as it is, as JSON writes it, in an address and in base64. A receiver that changes it
  in another way can still show it. If you replace a secret while a run waits for a report,
  the old value is not hidden in that report.
- Prefer a secret that can do only what the workflow needs, and that expires.

## Where a request can go

Only to a public address, by `https` and port 443, and to the host that is written in the
definition. A private address is refused, also when a public name points at it. If your
system is behind a firewall, it has to accept the requests from Tayzu: the signature says who
sent them, and the address does not.
