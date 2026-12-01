# Product requirements

MarketPilot AI gives a platform operator and independent company teams one workspace to manage brand, product, customer, content, campaign, sales and reporting operations.

## Release requirements

- Platform administration covers account lifecycle, access, subscriptions, integrations, usage, failures and business metrics. Every cross-tenant operation is authorized and audited.
- Company onboarding manages company and brand profiles, audiences, strategy, assets, budgets and searchable sources. Catalog supports imports, variants, verified pricing, stock, notifications and Shopify/WooCommerce sync.
- Unified Inbox and CRM cover official messaging channels, classification, grounded multilingual drafts, escalations, customers, leads, follow-ups, pipeline and conversions.
- Social and Content Studio cover brand-specific calendars, drafts, assets, publishing approvals, supported channels, and performance. Advertising covers approved launches and spend, creatives, experiments and campaign metrics.
- SEO and Competitor Intelligence use permissioned inputs. Analytics and reports label data provenance and distinguish observed metrics from estimates.
- Each of the 20 requested routes must support a real data-backed operation, with appropriate access, failure states and keyboard support.

## Acceptance

Exercise each tenant-sensitive action with two fixtures, deny cross-tenant reads and writes, test every provider workflow with fixtures then authorized staging accounts, and prove that retries cannot cause duplicate sends or unintended spend. Measure response quality, escalation accuracy, latency and per-tenant usage before enabling autonomous actions.
