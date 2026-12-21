// Common local response for the read-only generation step in component tests.
module.exports = function probe(route, faults) {
  const req = route.request();
  const protocol = req.headers()['x-masarat-delivery'];
  if (protocol === 'prepare') {
    const data = req.postDataJSON();
    if (!data.request?.idempotencyKey || Object.keys(data).length !== 1)
      faults.push('invalid preparation envelope');
    return route.fulfill({json:{generation:'c'.repeat(64),requiresReview:false}});
  }
  if (protocol !== 'ack' && (protocol !== 'v2' || req.headers()['x-masarat-generation'] !== 'c'.repeat(64)))
    faults.push('missing observed generation');
};
