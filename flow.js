// The conversation flow (a simple state machine).
// All products/options live in menu.json. Change texts in TEXT below or in menu.json -> "texts".
const defaultWa = require('./whatsapp');
const menu = require('./menu.json');

const B = menu.business || {};
const TEXT = Object.assign(
  {
    greet: `שלום! 👋 אני העוזר הדיגיטלי של ${B.name || 'האטליז'}. איך אפשר לעזור?`,
    chooseProduct: 'מה תרצו להזמין?',
    chooseQty: 'איזו כמות?',
    qtyOther: 'כתבו את הכמות הרצויה (למשל: 4 קילו)',
    askName: 'על איזה שם להרשום את ההזמנה?',
    askAddress: 'מה הכתובת למשלוח?',
    askWhenPickup: 'באיזו שעה תרצו לאסוף? (למשל: היום ב-17:00)',
    askWhenDelivery: 'מתי תרצו שנספק? (למשל: מחר בבוקר)',
    askMethod: 'איסוף עצמי או משלוח?',
    cancelled: 'ההזמנה בוטלה.',
    handoff: 'העברתי את הפנייה, ניצור איתכם קשר בהקדם 🙏',
    unsupported: 'אני מבין רק הודעות טקסט ולחיצות על כפתורים. אפשר ללחוץ על "דברו איתי" כדי שנחזור אליכם.',
    pleaseChoose: 'אפשר לבחור באחת האפשרויות 👇'
  },
  menu.texts || {}
);

const RESET_WORDS = ['תפריט', 'ביטול', 'menu'];
const productById = id => (menu.products || []).find(p => p.id === id);
const fresh = phone => ({ _id: phone, step: 'home', cart: [], draft: null, info: {}, updatedAt: Date.now() });
const resetChat = chat => Object.assign(chat, { step: 'home', cart: [], draft: null, info: {} });

async function handle({ db, phone, profileName, input, wa = defaultWa, phoneId = '', onOrder = null }) {
  const chats = db.collection('chats');
  let chat = await chats.findOne({ _id: phone });
  // start over if the last message was more than 6 hours ago
  if (!chat || Date.now() - (chat.updatedAt || 0) > 6 * 3600e3) chat = fresh(phone);
  const ctx = { db, wa, phone, profileName, chat, input, phoneId, onOrder };
  try {
    await route(ctx);
  } finally {
    chat.updatedAt = Date.now();
    await chats.replaceOne({ _id: phone }, chat, { upsert: true });
  }
}

async function route(c) {
  const { chat, input, wa, phone } = c;
  const text = (input.text || '').trim();
  if (input.kind === 'other') {
    await wa.sendText(phone, TEXT.unsupported);
    return sendHome(c);
  }
  if (input.kind === 'text' && RESET_WORDS.includes(text.toLowerCase())) {
    resetChat(chat);
    return sendHome(c);
  }
  if (input.id === 'cancel') {
    resetChat(chat);
    await wa.sendText(phone, TEXT.cancelled);
    return sendHome(c);
  }
  return (STEPS[chat.step] || STEPS.home)(c);
}

// ---------- helpers that send the next question ----------
async function sendHome(c) {
  c.chat.step = 'home';
  return c.wa.sendButtons(c.phone, TEXT.greet, [
    { id: 'order', title: 'הזמנה חדשה' },
    { id: 'info', title: 'שעות ומיקום' },
    { id: 'human', title: 'דברו איתי' }
  ]);
}

async function startOrder(c) {
  c.chat.step = 'product';
  const products = menu.products || [];
  if (products.length > 10) console.warn('Only the first 10 products are shown (WhatsApp list limit).');
  return c.wa.sendList(
    c.phone,
    TEXT.chooseProduct,
    'לתפריט',
    products.map(p => ({ id: 'p:' + p.id, title: p.name })),
    'מוצרים'
  );
}

async function askNextOption(c) {
  const { chat, wa, phone } = c;
  const product = productById(chat.draft.productId);
  const opt = (product.options || [])[chat.draft.optIdx];
  if (!opt) return askQty(c);
  chat.step = 'option';
  if (opt.choices.length <= 3) {
    return wa.sendButtons(phone, opt.label, opt.choices.map(ch => ({ id: 'o:' + ch.id, title: ch.label })));
  }
  return wa.sendList(phone, opt.label, 'בחירה', opt.choices.map(ch => ({ id: 'o:' + ch.id, title: ch.label })));
}

async function askQty(c) {
  const product = productById(c.chat.draft.productId);
  c.chat.step = 'qty';
  const rows = (product.quantities || []).map((q, i) => ({ id: 'q:' + i, title: q }));
  rows.push({ id: 'q:other', title: 'כמות אחרת' });
  return c.wa.sendList(c.phone, TEXT.chooseQty, 'כמות', rows, 'כמויות');
}

async function addToCart(c, qty) {
  const { chat, wa, phone } = c;
  const product = productById(chat.draft.productId);
  const item = { product: product.name, selections: Object.values(chat.draft.selections), qty };
  chat.cart.push(item);
  chat.draft = null;
  chat.step = 'more';
  return wa.sendButtons(phone, `נוסף להזמנה: ${itemLine(item)}\nרוצים להוסיף עוד?`, [
    { id: 'more', title: 'להוסיף עוד' },
    { id: 'done', title: 'סיום הזמנה' },
    { id: 'cancel', title: 'ביטול' }
  ]);
}

const itemLine = it => `${it.product}${it.selections.length ? ' (' + it.selections.join(', ') + ')' : ''} – ${it.qty}`;

function summaryText(chat) {
  const lines = chat.cart.map((it, i) => `${i + 1}. ${itemLine(it)}`);
  const i = chat.info;
  return [
    '📝 סיכום ההזמנה:',
    ...lines,
    '',
    `שם: ${i.name}`,
    `${i.method}${i.address ? ': ' + i.address : ''}`,
    `מתי: ${i.when}`
  ].join('\n');
}

async function askConfirm(c) {
  c.chat.step = 'confirm';
  return c.wa.sendButtons(c.phone, summaryText(c.chat) + '\n\nלאשר?', [
    { id: 'confirm', title: 'אישור ההזמנה' },
    { id: 'cancel', title: 'ביטול' }
  ]);
}

async function askWhen(c) {
  c.chat.step = 'when';
  return c.wa.sendText(c.phone, c.chat.info.method === 'משלוח' ? TEXT.askWhenDelivery : TEXT.askWhenPickup);
}

async function handoff(c) {
  await c.db.collection('requests').insertOne({
    phone: c.phone,
    name: c.profileName || '',
    status: 'new',
    createdAt: new Date()
  });
  resetChat(c.chat);
  return c.wa.sendText(c.phone, TEXT.handoff);
}

async function saveOrder(c) {
  const { db, chat, wa, phone, profileName } = c;
  const counter = await db
    .collection('counters')
    .findOneAndUpdate({ _id: 'orders' }, { $inc: { n: 1 } }, { upsert: true, returnDocument: 'after' });
  const n = counter.n;
  const order = {
    n,
    phone,
    phoneId: c.phoneId || '',
    whatsappName: profileName || '',
    customerName: chat.info.name,
    method: chat.info.method,
    address: chat.info.address || '',
    when: chat.info.when,
    items: chat.cart,
    status: 'new',
    createdAt: new Date()
  };
  await db.collection('orders').insertOne(order);
  if (c.onOrder) Promise.resolve(c.onOrder(order)).catch(e => console.error('onOrder error', e));
  const text = `✅ ההזמנה התקבלה! מספר הזמנה: #${n}\n\n${summaryText(chat)}\n\nתודה!`;
  resetChat(chat);
  return wa.sendText(phone, text);
}

// ---------- one handler per step ----------
const STEPS = {
  async home(c) {
    switch (c.input.id) {
      case 'order':
        return startOrder(c);
      case 'info':
        await c.wa.sendText(c.phone, `🕒 ${B.hours || ''}\n📍 ${B.address || ''}`);
        return sendHome(c);
      case 'human':
        return handoff(c);
      default:
        return sendHome(c);
    }
  },

  async product(c) {
    const id = (c.input.id || '').startsWith('p:') ? c.input.id.slice(2) : null;
    const product = id && productById(id);
    if (!product) return startOrder(c);
    c.chat.draft = { productId: product.id, optIdx: 0, selections: {} };
    return askNextOption(c);
  },

  async option(c) {
    const { chat, input } = c;
    const product = productById(chat.draft.productId);
    const opt = product.options[chat.draft.optIdx];
    const choice = opt && opt.choices.find(ch => 'o:' + ch.id === input.id);
    if (!choice) return askNextOption(c);
    chat.draft.selections[opt.id] = choice.label;
    chat.draft.optIdx += 1;
    return askNextOption(c);
  },

  async qty(c) {
    const { input, chat } = c;
    const product = productById(chat.draft.productId);
    if (input.id === 'q:other') {
      chat.step = 'qty_text';
      return c.wa.sendText(c.phone, TEXT.qtyOther);
    }
    const m = /^q:(\d+)$/.exec(input.id || '');
    const qty = m && (product.quantities || [])[Number(m[1])];
    if (!qty) return askQty(c);
    return addToCart(c, qty);
  },

  async qty_text(c) {
    if (c.input.kind !== 'text' || !c.input.text.trim()) return c.wa.sendText(c.phone, TEXT.qtyOther);
    return addToCart(c, c.input.text.trim().slice(0, 60));
  },

  async more(c) {
    if (c.input.id === 'more') return startOrder(c);
    if (c.input.id === 'done') {
      c.chat.step = 'name';
      return c.wa.sendText(c.phone, TEXT.askName);
    }
    return c.wa.sendText(c.phone, TEXT.pleaseChoose);
  },

  async name(c) {
    if (c.input.kind !== 'text' || !c.input.text.trim()) return c.wa.sendText(c.phone, TEXT.askName);
    c.chat.info.name = c.input.text.trim().slice(0, 60);
    if (B.delivery) {
      c.chat.step = 'method';
      return c.wa.sendButtons(c.phone, TEXT.askMethod, [
        { id: 'pickup', title: 'איסוף עצמי' },
        { id: 'delivery', title: 'משלוח' }
      ]);
    }
    c.chat.info.method = 'איסוף עצמי';
    return askWhen(c);
  },

  async method(c) {
    if (c.input.id === 'pickup') {
      c.chat.info.method = 'איסוף עצמי';
      return askWhen(c);
    }
    if (c.input.id === 'delivery') {
      c.chat.info.method = 'משלוח';
      c.chat.step = 'address';
      return c.wa.sendText(c.phone, TEXT.askAddress);
    }
    return c.wa.sendText(c.phone, TEXT.pleaseChoose);
  },

  async address(c) {
    if (c.input.kind !== 'text' || !c.input.text.trim()) return c.wa.sendText(c.phone, TEXT.askAddress);
    c.chat.info.address = c.input.text.trim().slice(0, 150);
    return askWhen(c);
  },

  async when(c) {
    if (c.input.kind !== 'text' || !c.input.text.trim()) return askWhen(c);
    c.chat.info.when = c.input.text.trim().slice(0, 80);
    return askConfirm(c);
  },

  async confirm(c) {
    if (c.input.id === 'confirm') return saveOrder(c);
    return c.wa.sendText(c.phone, TEXT.pleaseChoose);
  }
};

module.exports = { handle };
