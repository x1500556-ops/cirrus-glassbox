import express from 'express';
import { createSearchService } from './search-service.js';

const app = express();
app.use(express.json());

// Search endpoint used by the notebook page.
app.get('/api/search', async (req, res) => {
  const query = String(req.query.q ?? '').trim().slice(0, 120);
  if (!query) return res.json({ items: [] });
  res.json({ items: await search(query) });
});

app.get('/api/notes/:id', (req, res) => {
  res.json({ id: req.params.id, title: 'Example note', body: 'Body text' });
});

const search = createSearchService([
  { id: 'n1', title: 'Quarterly report', body: 'Revenue grew in every region.' },
  { id: 'n2', title: 'Hiring plan', body: 'The report recommends two engineers.' },
  { id: 'n3', title: 'Garden notes', body: 'Water the tomatoes on Tuesday.' },
]);

app.listen(3000, () => console.log('Northstar Notes ready on http://localhost:3000'));
