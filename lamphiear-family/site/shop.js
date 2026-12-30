// Shop: products come from config/shop.json (images in config/shop/).
// An order is a request saved in orders.json. Payment happens on Venmo, never here.
// Optional .env: ORDER_WEBHOOK_URL gets a small JSON POST per order (e.g. a Home
// Assistant webhook that notifies your phone). It never includes contact details.
const crypto = require('crypto');
const path = require('path');

const STATUSES = ['available', 'made_to_order', 'sold_out', 'soon'];
const MAX_ORDERS = 1000;

module.exports = function shop(app, { express, load, save, rateLimit, requireAdmin, readConfig, venmoUser, CONFIG_DIR }) {
  const FILE = 'orders.json';
  const data = load(FILE, { orders: [] });
  const persist = () => save(FILE, data);
  const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

  function catalog() {
    const c = readConfig('shop.json', { products: [] });
    const products = (c.products || [])
      .filter((p) => p && /^[a-z0-9-]{1,40}$/.test(p.id || '') && p.name)
      .map((p) => {
        const price = Math.round(Number(p.price) * 100) / 100;
        const priced = price > 0 && price <= 5000;
        let status = STATUSES.includes(p.status) ? p.status : 'soon';
        if (!priced && status !== 'sold_out') status = 'soon'; // nothing can be ordered without a price
        return {
          id: p.id,
          name: String(p.name),
          category: String(p.category || ''),
          maker: String(p.maker || ''), // which family member makes it
          description: String(p.description || ''),
          price: priced ? price : null,
          status,
          icon: String(p.icon || '🎁').slice(0, 8),
          color: /^#[0-9a-f]{3,8}$/i.test(p.color || '') ? p.color : '#4fd1e8',
          image: /^[\w.-]+$/.test(p.image || '') ? '/shop-images/' + p.image : null,
          options: (Array.isArray(p.options) ? p.options : []).map((o) => clean(o, 60)).filter(Boolean).slice(0, 20),
          personalize: p.personalize ? clean(p.personalize, 100) : null,
          maxQty: Math.max(1, Math.min(50, parseInt(p.maxQty, 10) || 10)),
        };
      });
    return { title: String(c.title || 'Shop'), intro: String(c.intro || ''), fulfillment: String(c.fulfillment || ''), products };
  }
  const canOrder = (p) => p.status === 'available' || p.status === 'made_to_order';

  app.use('/shop-images', express.static(path.join(CONFIG_DIR, 'shop'), { maxAge: '1h' }));
  app.get('/api/shop', (req, res) => res.json(catalog()));

  app.post('/api/shop/orders', rateLimit('order', 6, 10 * 60 * 1000), (req, res) => {
    const b = req.body || {};
    if (b.website) return res.status(400).json({ error: 'Could not send that order.' }); // hidden field only bots fill in
    const p = catalog().products.find((x) => x.id === b.product);
    if (!p) return res.status(404).json({ error: 'That item is no longer in the shop.' });
    if (!canOrder(p)) return res.status(409).json({ error: "That item can't be ordered right now." });
    const qty = Number(b.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > p.maxQty) return res.status(400).json({ error: `Pick a quantity from 1 to ${p.maxQty}.` });
    const option = clean(b.option, 60);
    if (p.options.length && !p.options.includes(option)) return res.status(400).json({ error: 'Pick one of the options.' });
    const name = clean(b.name, 60);
    const contact = clean(b.contact, 100);
    if (!name) return res.status(400).json({ error: 'Enter your name.' });
    if (contact.length < 5) return res.status(400).json({ error: 'Enter an email or phone number so we can reach you.' });
    if (data.orders.length >= MAX_ORDERS) return res.status(503).json({ error: 'The order book is full. Please contact BL directly.' });

    const order = {
      id: crypto.randomBytes(3).toString('hex').toUpperCase(),
      t: Date.now(),
      status: 'new',
      product: p.id,
      productName: p.name,
      qty,
      option: p.options.length ? option : '',
      personalization: p.personalize ? clean(b.personalization, 300) : '',
      note: clean(b.note, 500),
      name,
      contact,
      total: Math.round(p.price * qty * 100) / 100, // always from the catalog, never from the browser
    };
    data.orders.push(order);
    persist();
    const hook = process.env.ORDER_WEBHOOK_URL;
    if (hook) {
      fetch(hook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: order.id, product: order.productName, qty, total: order.total, name }),
        signal: AbortSignal.timeout(8000),
      }).catch((e) => console.error('order webhook:', e.message));
    }
    res.json({ id: order.id, total: order.total, venmo: venmoUser(), venmoNote: `Order ${order.id}: ${qty} x ${p.name}`.slice(0, 120) });
  });

  // Orders hold people's contact details, so everything below is admin only.
  const newestFirst = () => [...data.orders].reverse();
  app.post('/api/shop/orders/list', requireAdmin, (req, res) => res.json({ orders: newestFirst() }));
  app.post('/api/shop/orders/:id/status', requireAdmin, (req, res) => {
    const o = data.orders.find((x) => x.id === req.params.id);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    if (!['new', 'paid', 'done'].includes(req.body?.status)) return res.status(400).json({ error: 'Bad status' });
    o.status = req.body.status;
    persist();
    res.json({ orders: newestFirst() });
  });
  app.post('/api/shop/orders/:id/delete', requireAdmin, (req, res) => {
    data.orders = data.orders.filter((x) => x.id !== req.params.id);
    persist();
    res.json({ orders: newestFirst() });
  });
};
