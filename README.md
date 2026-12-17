# SCRIM

Private AI on Elysium (99901). Every model behind one API, paid per call in credits, with a signed receipt for every answer.

- **Private tier**: open models served inside a TEE (GPU enclave). Prompts are decrypted only in the enclave; attestation report per call at `/v1/attestation/{receipt}`. Fee: upstream + 20%.
- **Anonymous tier**: every other model, called from our account with zero-data-retention routing. Fee: upstream + 15%.
- **Router**: `model: "auto"` sends personal prompts to an enclave, hard prompts to a strong model, light prompts to a fast one.
- **Drop-in API**: OpenAI `POST /v1/chat/completions` (streaming) and Anthropic `POST /v1/messages` (streaming).
- **Receipts**: hashes of prompt and answer, model, tier, tokens, price, time; ed25519-signed; batched into a Merkle root every minute and written onchain. 24-hour challenge window before a charge settles.
- **Wallet-signed keys**: budget, daily cap, calls per minute, model list, expiry. Refused calls cost nothing.
- **Private memory**: up to 1,500 tokens of facts, AES-256-GCM at rest, read only by private models.
- **Credits**: 1 credit = $1. Top up with USDC, HYPE or the token. Redeem unused credits in the asset paid.
- **Telegram agent**: four desks (chat, market, research, assistant), groups, `/link` from the app.

Zero dependencies. Node 22+.

```
npm start      # :8396
npm test       # end-to-end checks in test mode
```

## Environment

| Variable | What |
|---|---|
| OPENROUTER_API_KEY | anonymous tier upstream |
| TEE_API_KEY | private tier upstream (TEE models, attestation) |
| TREASURY | reserve wallet that receives top-ups |
| TREASURY_SECRET | 32-byte hex private key of the reserve: seals roots onchain, pays redemptions |
| TOKEN_ADDRESS (the $SCRIM contract) | enables paying and holding with the token |
| TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_NAME | the Telegram agent |
| RPC_URL | defaults to https://rpc.elysium.kinetiq.xyz |
| DATA_PATH | ledger file (put it on a persistent disk) |
| SITE_URL, X_URL, GH_URL, ADMIN_KEY, PRO_HOLD, PRO_MONTHLY, MEMORY_SECRET, RECEIPT_SECRET | optional |

MIT licensed.
