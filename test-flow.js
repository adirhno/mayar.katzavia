// Runs the whole order flow in memory (no WhatsApp, no MongoDB): npm test
const assert = require('assert');
const { handle } = require('./flow');

function fakeDb() {
  const cols = {};
  const col = name =>
    (cols[name] = cols[name] || {
      docs: [],
      async findOne(q) { return this.docs.find(d => d._id === q._id) || null; },
      async replaceOne(q, doc) { this.docs = this.docs.filter(d => d._id !== q._id); this.docs.push(JSON.parse(JSON.stringify(doc))); },
      async insertOne(doc) { this.docs.push(doc); },
      async findOneAndUpdate(q, u) {
        let d = this.docs.find(x => x._id === q._id);
        if (!d) { d = { _id: q._id, n: 0 }; this.docs.push(d); }
        d.n += u.$inc.n;
        return d;
      }
    });
  return { collection: col };
}

const sent = [];
const wa = {
  sendText: async (to, t) => sent.push(['text', t]),
  sendButtons: async (to, t, b) => sent.push(['buttons', t, b.map(x => x.id)]),
  sendList: async (to, t, l, r) => sent.push(['list', t, r.map(x => x.id)])
};

(async () => {
  const db = fakeDb();
  const notified = [];
  const say = input => handle({ db, phone: '972500000000', profileName: 'Test', input, wa, phoneId: 'PID1', onOrder: async o => notified.push(o) });
  const reply = id => say({ kind: 'reply', id });
  const text = t => say({ kind: 'text', text: t });

  await text('היי');           // greeting
  await reply('order');        // product list
  await reply('p:chicken');    // skin?
  await reply('o:without');    // cut?
  await reply('o:cut');        // quantity
  await reply('q:1');          // added -> more?
  await reply('done');         // name
  await text('דני');           // when
  await text('היום ב-17:00');  // confirm
  await reply('confirm');      // saved

  const orders = db.collection('orders').docs;
  assert.strictEqual(orders.length, 1);
  assert.strictEqual(orders[0].items[0].product, 'עוף');
  assert.deepStrictEqual(orders[0].items[0].selections, ['בלי עור', 'חתוך']);
  assert.strictEqual(orders[0].items[0].qty, 'קילו');
  assert.strictEqual(orders[0].customerName, 'דני');
  assert.strictEqual(orders[0].phoneId, 'PID1');
  assert.strictEqual(notified.length, 1);
  assert.strictEqual(notified[0].n, orders[0].n);
  console.log('OK - order saved:', JSON.stringify(orders[0].items));
  console.log('Messages sent:', sent.length);
})().catch(e => { console.error('FAILED', e); process.exit(1); });
