| | claude-haiku-5-5, dev | claude-haiku-5-5, holdout | claude-opus-5-6, dev | claude-opus-5-6, holdout |
|---|---|---|---|---|
| Invoices | 24 | 16 | 24 | 16 |
| **Wrongly marked ready** | **0** | **0** | **0** | **0** |
| **Bill with a wrong value** | **0** | **0** | **0** | **0** |
| Good invoices sent to a person | 2 (d02, d09) | 4 (h02, h04, h05, h06) | 0 | 1 (h04) |
| Right decision | 91.7% | 75.0% | 100.0% | 93.8% |
| Different reasons than the label | 4 (d02, d09, d14, d16) | 11 (h02, h04, h05, h06, h09, h10, h11, h12, h13, h14, h15) | 0 | 2 (h04, h15) |
| Fields right | 98.4% of 254 | 93.8% of 177 | 100.0% of 254 | 98.9% of 177 |
| Fields right, from the right place | 98.4% | 93.2% | 100.0% | 98.9% |
| Fields that are not on the page | 0 | 0 | 0 | 0 |
| Sent to a person (should be) | 54.2% (45.8%) | 56.2% (31.2%) | 45.8% (45.8%) | 37.5% (31.2%) |
| Mean cost per invoice | $0.0010 | $0.0011 | $0.0220 | $0.0240 |
| Median time per invoice | 6.0 s | 6.9 s | 4.4 s | 4.8 s |
