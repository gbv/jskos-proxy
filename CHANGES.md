# 0.6.0

- Show qualified statements using jskos-vue #59
- Update jskos-vue to 0.7.1 and Vue to 3.5.46
- Fix search suggestions containing special characters #89
- Fix suggestion dropdown background in dark mode #88
- Respect selected language in vocabulary search suggestions #90
- Fix resolution of deprecated concept URIs #77
- Add registry fallback for concept URI resolution #80
- Resolve explicit URI queries at root in JSKOS and RDF formats #81
- Document local vocabulary URI path constraints #75

# 0.5.4

- Implement per-backend caching for backend requests #87
- Fix concept redirects for schemes with external canonical URIs
- Migrate server and backend tests to Vitest
- Add a Husky pre-commit hook for running tests

# 0.5.3

- Fix case of one single vocabulary from backend results in an error
- Add CORS headers
