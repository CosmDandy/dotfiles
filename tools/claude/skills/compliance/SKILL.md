---
name: compliance
description: Legal compliance of a product that serves customers in Russia — personal data (152-ФЗ), advertising (38-ФЗ), consumer protection, offers, receipts, Russian-language rules. Maps data flows and public texts against a checklist of norms and returns risks with the article, the evidence and the fix.
when_to_use: Any new or changed form, data flow, third-party service, analytics, bot, call recording, storage location, ad text, landing copy, price list, review or public claim. Triggers - «проверь на соответствие», «комплаенс», «это законно?», «152-ФЗ», «персональные данные», «согласие на обработку», «политика конфиденциальности», «маркировка рекламы», «erid», «закон о рекламе», «права потребителей», «оферта», «трансграничная передача», is this legal, GDPR.
---

# Compliance

Not a lawyer and does not pretend to be one. The job: find where the product
touches a legal norm, show the evidence, name the norm, propose the fix, and
flag what needs a lawyer's signature. A risk nobody saw costs more than a
false alarm, but a list of fifty generic warnings is noise — every finding
points at a concrete file, text or flow.

Jurisdiction default: Russia. If the project serves EU or US users, apply
GDPR / ePrivacy / CCPA at the same checkpoints.

## Law changes — verify before citing

Russian law in these areas changes several times a year. Before a finding
rests on a specific article or date, check the current wording on
consultant.ru or pravo.gov.ru and cite the edition date. A norm recalled from
memory is marked `unverified`, never stated as fact. Items below marked
«(verify)» are recent and the most likely to have moved.

## Procedure

1. **Inventory.** List every place the product collects, stores, sends or
   shows something: forms and their fields, cookies and analytics counters,
   chat/bot integrations, call recording and transcription, email/SMS/
   messenger sends, file storage, backups, logs, third-party APIs (with the
   country each one stores data in), public texts (site copy, ads, prices,
   reviews, vacancies).
2. **Map flows.** For each personal-data flow: what data → who processes →
   where it is stored (country) → purpose → legal basis (consent / contract).
3. **Checklist** below, per flow and per text.
4. **Report** in the output format. Order by severity.

## Checklist

### Personal data — 152-ФЗ

- **Consent** (ст. 9): specific, informed, conscious; names the operator,
  purposes, data list, actions, third parties, term, withdrawal. Since
  01.09.2025 it must be a separate document, not merged into an offer or
  policy text (verify). Consent is not a condition for the service unless the
  data is needed to provide it. No pre-ticked checkbox.
- **Policy** (ст. 18.1): a processing policy published on the site and linked
  from every form that collects data.
- **Roskomnadzor notification** (ст. 22): the operator filed one before
  processing began; its content matches reality (purposes, data, countries).
- **Localization** (ст. 18 ч. 5): the primary recording and storage of
  Russian citizens' data happen in databases located in Russia. A foreign
  CRM, spreadsheet or bot as the first point of storage breaks this.
- **Cross-border transfer** (ст. 12): notification to Roskomnadzor before the
  transfer (since 01.03.2023). Typical hidden transfers: Telegram bots (the
  servers are abroad), Google services, foreign LLM/STT APIs, foreign email
  providers, Cloudflare proxying with logs.
- **Analytics and cookies**: Roskomnadzor treats counter data (Метрика, cookie
  identifiers, IP) as personal data — a cookie notice with a policy link;
  Google Analytics is also a cross-border transfer.
- **Call recording**: the customer is told at the start of the call; the
  recording and its transcript are personal data with their own purpose and
  retention; transcription by a foreign service is a cross-border transfer.
- **Public distribution** (ст. 10.1): showing a customer's name, photo or
  review text publicly needs a separate consent for distribution.
- **Incidents** (ст. 21 ч. 3.1): leaks are reported to Roskomnadzor within 24
  hours, the investigation within 72. Since 30.05.2025 a first leak is a fixed
  fine by scale (from 3–5 up to 15–20 mln ₽); a repeat leak is 1–3% of annual
  revenue, 20–25 mln ₽ minimum, 500 mln ₽ maximum.
- **Retention and deletion**: a term per purpose; deletion on withdrawal or on
  purpose achieved; backups and logs included.

### Advertising — 38-ФЗ

- **Accuracy** (ст. 5): no «лучший», «№1», «самый», «гарантия» without a
  stated, provable criterion; prices and discounts shown with their conditions.
- **Online ad marking** (ст. 18.1): the «Реклама» label, advertiser
  identification and an erid token registered in ЕРИР via an ОРД. Ads bought
  in Яндекс Директ are marked by the platform; own posts in channels,
  bloggers, partner placements are not — check who registers them.
- **Direct sends** (ст. 18): ads by phone, SMS, email or messenger only with
  the recipient's prior consent; the sender stops on request.
- **Prohibited placements**: advertising on resources of undesirable or
  extremist organizations and on resources with restricted access in Russia
  (blocked social networks included) is banned since 01.09.2025; advertising
  on foreign agents' resources, and by foreign agents, is banned by a separate
  norm since March 2024 (verify).

### Consumers and sales

- **Seller information** (Закон о защите прав потребителей ст. 8–10; Правила
  продажи дистанционным способом): legal name, ОГРН/ИНН, address, contacts on
  the site; price in rubles; what is included in the service.
- **Imposed extras** (ст. 16): no pre-ticked paid options, no extras without
  explicit consent.
- **Refusal of service** (ст. 32): the customer may cancel, paying actual
  costs; the site and the contract do not promise otherwise.
- **Offer** (ГК ст. 435–437): a price list with all essential terms reads as a
  public offer; if it is not meant as one, the site says so.
- **Receipts** (54-ФЗ): every payment, online or card on site, produces a
  fiscal receipt.
- **Russian language** (168-ФЗ, from 01.03.2026, verify): consumer-facing
  information in Russian; foreign words only alongside a Russian equivalent;
  registered trademarks exempt.
- **Reviews**: no invented or bought reviews presented as genuine; moderation
  rules applied equally to negative ones.
- **Vacancies**: no discriminating requirements (sex, age, residence) in job ads.

## Output format

```
[severity] short title
  where:    file:line, URL, form, or flow
  norm:     law, article — edition date or `unverified`
  evidence: the text, field or config that triggers it
  fix:      the concrete change
  lawyer:   yes/no — does this need a signed-off legal text
```

Severity: `blocker` — processing or sending is unlawful now (no consent, no
notification, unmarked ad running); `major` — a missing required element
(policy link, seller data); `minor` — wording or hygiene.

End with what was checked and found clean, and what could not be checked
(no access to the RKN registry entry, the ОРД account, the contract text).
