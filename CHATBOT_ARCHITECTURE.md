# Chatbot architecture

The Command Center panel sends a question and explicitly selected interpretation mode to the company assistant API. The company comes from the authenticated route and verified membership. The request body accepts only a question and mode.

Company-data lookup classifies common questions locally. Optional OpenAI mode uses the existing Responses adapter with a strict schema for topic, language, product, date window and specialist. The server validates the response before selecting a fixed parameterized query. The provider receives the question for interpretation. Query results, company IDs and database credentials remain server-side. The browser renders the returned rows directly, so the model cannot invent a stock level or approval status.

Operational records come from PostgreSQL. Company profile uses the existing profile fields. A future company-document intent can reuse tenant-scoped knowledge retrieval with source citations. Keep that retrieval separate from current stock and approval records. Retrieval timestamps describe when the assistant fetched data. Individual row times describe when the underlying event or operation was recorded.

Future delegation should use allowlisted references to the existing Inventory Manager, Sales Manager, Marketing Director and Customer Support profiles. Validate the selected company, enabled agent, permissions and policy before submitting to the existing Supervisor. Return the existing execution ID and poll its real status. Stock or external actions will need separately authorized capabilities and existing business-service enforcement. Phase 1 exposes no delegation or action tool.
