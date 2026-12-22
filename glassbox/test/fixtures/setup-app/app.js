// Tiny fixture used by the setup/MCP tests. It is never served over the network.
const searchInput = document.querySelector('#search');
const searchButton = document.querySelector('#search-button');
const resultsEl = document.querySelector('#results');

let searchResults = [];

async function runSearch(query) {
  const trimmed = query.trim();
  if (!trimmed) {
    searchResults = [];
    renderResults(searchResults);
    return;
  }
  const response = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
  searchResults = await response.json();
  renderResults(searchResults);
}

function renderResults(items) {
  resultsEl.replaceChildren();
  for (const item of items) {
    const li = document.createElement('li');
    li.textContent = item.title;
    resultsEl.append(li);
  }
}

searchInput.addEventListener('input', (event) => {
  runSearch(event.target.value);
});

searchButton.addEventListener('click', () => {
  runSearch(searchInput.value);
});
