# Prexzy Public API Gateway

Version: 1.0.0

## Purpose
Use Prexzy as an additional API source for public web discovery, platform-specific search, AI-assisted lookups, image creation, speech generation, and other documented utilities.

## Service
- Documentation: https://docs.prexzyapis.com/
- Base URL: https://prexzyapis.com
- The documentation currently advertises a public gateway with no API key and GET/POST access. Treat that as the provider's published offer, not as a guarantee of unlimited throughput, uptime, or upstream availability.

## Discovery workflow
1. Open the documentation and search for the endpoint matching the user's actual task.
2. Open that endpoint's own documentation and read its HTTP method, path, required parameters, optional parameters, and response shape.
3. Call the exact path under the base URL using Mills' existing HTTP request tool and its actual argument schema.
4. Keep requests bounded: use timeouts and response-size limits, avoid bursts, and retry a transient 429/5xx no more than once.
5. Validate returned data, preserve source URLs and metadata, and distinguish empty responses, provider errors, and successful results.
6. If an endpoint fails or its schema is unclear, use another documented endpoint or another search provider. Never invent parameter names or results.

## Useful catalogue areas
- Search: platform-specific public search, including YouTube, Telegram, source code, music, games, and other catalogued services.
- Artificial Intelligence: documented chat and content-generation endpoints.
- Image Creator: image and graphic generation endpoints.
- Text To Speech: voice and speech generation endpoints.
- Download: media metadata and retrieval endpoints where documented.
- Tools: compilers, converters, language utilities, and other helpers.

## Example documented paths
These are endpoint paths only; always consult each endpoint's current detail page for required query/body parameters:
- `/search/youtube`
- `/search/telegram-v6`
- `/search/sourcegraph`
- `/ai/aiwriter-chat`
- `/ai/aiserv`

## Operating rules
- Use Prexzy to expand discovery and source coverage, not as the sole authority for critical facts.
- Do not transmit passwords, cookies, access tokens, private user records, or other secrets.
- Do not assume a result is current or correct until its source and timestamp are checked.
- Respect endpoint-specific constraints and upstream service limits.
- Report the actual endpoint used and whether the response was verified.
- Do not claim the integration is live until a real request has succeeded in Mills' runtime.
