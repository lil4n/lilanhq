'use strict';
/* Trade presets: business voice, price list and (for the public demo) sample inbox data. */

const PLUMBER = {
  label: 'Plumber',
  settings: {
    businessName: 'Riverstone Plumbing & Heating',
    phone: '01 555 0187',
    businessEmail: 'hello@riverstoneplumbing.example',
    address: '4 Mill Lane, Dublin',
    tone: 'friendly',
    signature: 'The Riverstone Team',
    rules: 'Never promise a fixed price before seeing the job. For 1-2 star reviews, apologise and invite the customer to call us. Keep replies under 60 words. Always mention that we are fully insured and offer emergency call-outs.',
    reviewLink: 'https://g.page/r/riverstone-plumbing/review'
  },
  catalogue: [
    { name: 'Call-out & diagnosis', price: 60 },
    { name: 'Boiler service', price: 90 },
    { name: 'Leak repair (from)', price: 120 },
    { name: 'Tap replacement', price: 85 },
    { name: 'Radiator install (from)', price: 240 },
    { name: 'Drain unblock', price: 110 },
    { name: 'Thermostat fitting', price: 130 },
    { name: 'Emergency call-out (evening)', price: 150 }
  ],
  samples: {
    reviews: [
      { author: 'Rachel Byrne', rating: 5, text: 'Boiler died on a Sunday and they were out within the hour. Fixed the pressure valve, showed me what went wrong and charged exactly what was quoted. Lifesavers.' },
      { author: 'Declan Moore', rating: 5, text: 'Replaced our bathroom taps and sorted a slow leak under the sink. Tidy, friendly and left the place cleaner than they found it.' },
      { author: 'Aisling Doyle', rating: 4, text: 'Great job unblocking the drain and very fair price. Only knocked a star because the first appointment window slipped by an hour.' },
      { author: 'Tom Reilly', rating: 2, text: 'Waited in all afternoon for a call-out and nobody arrived. When I rang, the office said the plumber had been held up and nobody called me back.' },
      { author: 'Grace Murphy', rating: 1, text: 'Charged me for a call-out and the leak came back two days later. Very disappointed with how it was handled.' }
    ],
    emails: [
      { fromName: 'Fiona Walsh', fromEmail: 'fiona.walsh@example.com', subject: 'Boiler making a banging noise', body: 'Hi, our boiler has started making a loud banging noise when it heats up. Could someone take a look this week? Thanks, Fiona' },
      { fromName: 'Owen Byrne', fromEmail: 'owen.byrne@example.com', subject: 'Quote for a new radiator', body: 'Hello, I would like a quote to install a new radiator in our spare room. It is about 4 metres from the nearest pipe. Thanks, Owen' },
      { fromName: 'Mary Kelly', fromEmail: 'mary.kelly@example.com', subject: 'Unhappy with the leak repair', body: 'Hi, the leak under the kitchen sink has come back after last week\'s visit. I am really unhappy as I paid for a repair. Please call me.' },
      { fromName: 'Sean Murphy', fromEmail: 'sean.murphy@example.com', subject: 'Bathroom tap dripping', body: 'Good morning, the cold tap in the bathroom has started dripping constantly. How much would it cost to replace? Thanks.' }
    ],
    leads: [
      { name: 'Sarah Mitchell', contact: '07700 900123', source: 'Website form', message: 'Hi, I have a burst pipe under the sink and water is leaking badly. Can someone come today?', status: 'new' },
      { name: 'Tom Reid', contact: '0871234567', source: 'Website form', message: 'Chipped radiator valve this morning - is there any chance of being seen today?', status: 'new' },
      { name: 'James Cooper', contact: 'james.cooper@example.com', source: 'Instagram DM', message: 'How much do you charge for a boiler service? Just getting a few prices first.', status: 'new' },
      { name: 'Priya Shah', contact: 'priya.shah@example.com', source: 'Email', message: 'We are thinking about a new heating system later this year - just looking for some general info for now.', status: 'new' }
    ],
    bookings: [
      { name: 'Orla Murphy', contact: '087 555 0140', service: 'Boiler service', price: 90, dayOffset: 1, hour: 9, minute: 0 },
      { name: 'Declan Walsh', contact: '087 555 0155', service: 'Leak repair (from)', price: 120, dayOffset: 2, hour: 11, minute: 0 }
    ],
    quotes: [
      { customerName: 'Aoife Byrne', customerEmail: 'aoife.byrne@example.com', notes: 'Call-out and full boiler service. Valid for 14 days.', items: [{ name: 'Call-out & diagnosis', qty: 1 }, { name: 'Boiler service', qty: 1 }], status: 'sent', daysAgo: 2, followUpDue: true },
      { customerName: 'David Byrne', customerEmail: 'david.byrne@example.com', notes: 'New radiator supplied and fitted in the spare room.', items: [{ name: 'Radiator install (from)', qty: 1 }], status: 'accepted', daysAgo: 5 }
    ],
    documents: [
      { vendor: 'Trade Supplies Ltd', ref: 'INV-4821', net: 180, vat: 41.4, total: 221.4, currency: 'EUR', rawText: 'Trade Supplies Ltd\nInvoice No: INV-4821\nBoiler parts and fittings €180.00\nVAT (23%): €41.40\nTotal: €221.40' }
    ]
  }
};

const ELECTRICIAN = {
  label: 'Electrician',
  settings: {
    businessName: 'Northside Electrical',
    phone: '01 555 0144',
    businessEmail: 'hello@northsideelectrical.example',
    address: '18 Northside Road, Dublin',
    tone: 'professional',
    signature: 'The Northside Electrical Team',
    rules: 'Never give a price for rewiring without a site visit. For 1-2 star reviews, apologise and invite the customer to call us. Keep replies under 60 words. Mention that we are registered and fully insured.',
    reviewLink: ''
  },
  catalogue: [
    { name: 'Call-out & inspection', price: 70 },
    { name: 'Socket replacement', price: 65 },
    { name: 'Light fitting install', price: 75 },
    { name: 'Fuse board upgrade (from)', price: 450 },
    { name: 'EV charger install (from)', price: 520 },
    { name: 'Smoke alarm fitting', price: 60 },
    { name: 'Outdoor light install', price: 110 },
    { name: 'Emergency call-out (evening)', price: 160 }
  ],
  samples: {
    reviews: [
      { author: 'Niamh Kelly', rating: 5, text: 'Fitted a new fuse board and three extra sockets in half a day. Explained everything clearly, certified and left the place spotless.' },
      { author: 'Brian O\'Connor', rating: 5, text: 'Installed our EV charger and sorted the outdoor lights. Great communication from start to finish.' },
      { author: 'Laura Walsh', rating: 4, text: 'Fixed a tripping socket quickly and at a fair price. Only four stars as the first visit was rescheduled by a day.' },
      { author: 'Derek Byrne', rating: 2, text: 'Quoted for a light fitting over the phone, then the price went up on the day with no warning. Not happy with how it was handled.' },
      { author: 'Aoife Murphy', rating: 5, text: 'Smoke alarms fitted in every room and a faulty switch replaced while he was here. Friendly and thorough.' }
    ],
    emails: [
      { fromName: 'Sinead Doyle', fromEmail: 'sinead.doyle@example.com', subject: 'Sockets keep tripping', body: 'Hi, the sockets in our kitchen keep tripping the fuse board whenever we use the kettle and toaster together. Could someone come and look this week? Thanks, Sinead' },
      { fromName: 'Peter Ryan', fromEmail: 'peter.ryan@example.com', subject: 'Quote for an EV charger', body: 'Hello, I would like a quote to install an EV charger in the garage. The fuse board was upgraded two years ago. Thanks, Peter' },
      { fromName: 'Ann Murphy', fromEmail: 'ann.murphy@example.com', subject: 'Unhappy with the outdoor light job', body: 'Hi, the outdoor light you fitted last week has stopped working and nobody has called me back. I am really disappointed. Please call me.' },
      { fromName: 'Paul Kelly', fromEmail: 'paul.kelly@example.com', subject: 'Fitting two new light fittings', body: 'Good morning, how much would it cost to fit two ceiling light fittings in the hallway? Thanks.' }
    ],
    leads: [
      { name: 'Mark Dunne', contact: '0871234567', source: 'Website form', message: 'Hi, the power in half the house has gone and the fuse board is buzzing. Can an electrician come today?', status: 'new' },
      { name: 'Karen Byrne', contact: 'karen.byrne@example.com', source: 'Website form', message: 'Need two sockets moved in the kitchen before our new counter goes in next week. What would that cost?', status: 'new' },
      { name: 'Daniel Walsh', contact: 'daniel.walsh@example.com', source: 'Instagram DM', message: 'How much for a smoke alarm certificate? Just getting a few prices first.', status: 'new' },
      { name: 'Eve Ryan', contact: 'eve.ryan@example.com', source: 'Email', message: 'We are thinking about an EV charger later this year - just looking for some general info for now.', status: 'new' }
    ]
  }
};

const HANDYMAN = {
  label: 'Handyman',
  settings: {
    businessName: 'Fixwell Handyman Services',
    phone: '01 555 0166',
    businessEmail: 'hello@fixwell.example',
    address: '7 Bridge Street, Dublin',
    tone: 'friendly',
    signature: 'The Fixwell Team',
    rules: 'Never promise a fixed price before seeing the job. For 1-2 star reviews, apologise and invite the customer to call us. Keep replies under 60 words. Offer a half-day rate for bigger jobs.',
    reviewLink: ''
  },
  catalogue: [
    { name: 'Small job call-out (first hour)', price: 55 },
    { name: 'Shelf / picture hanging', price: 45 },
    { name: 'Flat-pack furniture assembly', price: 60 },
    { name: 'Door lock replacement', price: 85 },
    { name: 'Curtain rail fitting', price: 50 },
    { name: 'Fence panel repair', price: 120 },
    { name: 'Half-day rate (4 hours)', price: 180 },
    { name: 'Full-day rate (8 hours)', price: 320 }
  ],
  samples: {
    reviews: [
      { author: 'Ciara Nolan', rating: 5, text: 'Built two wardrobes and a bookcase in one afternoon. Punctual, tidy and the finish is perfect.' },
      { author: 'Seamus Byrne', rating: 5, text: 'Replaced our front door lock and fixed a wobbly fence panel the same morning. Great value.' },
      { author: 'Fiona Ryan', rating: 4, text: 'Hanged curtains, shelves and a mirror for us. Lovely work, just arrived a little later than planned.' },
      { author: 'John Murphy', rating: 2, text: 'Booked a half-day for a list of jobs and only half got finished. Felt rushed and nobody followed up.' },
      { author: 'Grainne Kelly', rating: 5, text: 'Assembled a flat-pack wardrobe and chest of drawers - saved us a whole weekend of stress!' }
    ],
    emails: [
      { fromName: 'Orla Murphy', fromEmail: 'orla.murphy@example.com', subject: 'Flat-pack wardrobe assembly', body: 'Hi, I have a flat-pack wardrobe and two bedside lockers to assemble. Could someone come this week? Thanks, Orla' },
      { fromName: 'David Kelly', fromEmail: 'david.kelly@example.com', subject: 'Quote for a fence repair', body: 'Hello, three fence panels came down in the wind. Could you quote to replace them? Thanks, David' },
      { fromName: 'Marie Byrne', fromEmail: 'marie.byrne@example.com', subject: 'Unhappy with the shelf job', body: 'Hi, the shelves you put up in the kitchen have started pulling away from the wall. I am really disappointed. Please call me.' },
      { fromName: 'Kieran Walsh', fromEmail: 'kieran.walsh@example.com', subject: 'Fitting a new door lock', body: 'Good morning, how much would it cost to replace the lock on our back door? Thanks.' }
    ],
    leads: [
      { name: 'Claire Ryan', contact: '0871234567', source: 'Website form', message: 'Hi, I have a flat-pack wardrobe to assemble and a curtain rail to fit. Can someone come this week?', status: 'new' },
      { name: 'Liam Doyle', contact: 'liam.doyle@example.com', source: 'Website form', message: 'Two fence panels came down in the storm - how much to repair them?', status: 'new' },
      { name: 'Roisin Kelly', contact: 'roisin.kelly@example.com', source: 'Instagram DM', message: 'How much do you charge for a half-day of small jobs? Just getting a few prices first.', status: 'new' },
      { name: 'Hugh Murphy', contact: 'hugh.murphy@example.com', source: 'Email', message: 'We are thinking about getting some built-in shelving later in the year - just looking for some general info for now.', status: 'new' }
    ]
  }
};

const TENNIS = {
  label: 'Tennis coach',
  settings: {
    businessName: 'Tennis Lilan',
    phone: '+34 600 555 142',
    businessEmail: 'hello@tennislilan.example',
    address: 'Av. del Tenis 12, Mallorca',
    tone: 'friendly',
    signature: 'Coach Lilan',
    rules: 'Never promise a court booking before confirming availability. For 1-2 star reviews, apologise and invite the player to call or message us. Keep replies under 60 words. Mention that we coach all levels and keep junior groups to 4 players max.',
    reviewLink: 'https://g.page/r/tennis-lilan/review'
  },
  catalogue: [
    { name: '1-to-1 lesson (60 min)', price: 50 },
    { name: '5-lesson pack', price: 225 },
    { name: 'Junior group session (max 4)', price: 18 },
    { name: 'Match-play coaching', price: 60 },
    { name: 'Racket stringing', price: 25 },
    { name: 'Video analysis', price: 40 },
    { name: 'Serve clinic', price: 35 },
    { name: 'Hitting session (45 min)', price: 30 }
  ],
  samples: {
    reviews: [
      { author: 'Elena Ruiz', rating: 5, text: 'My one-handed backhand finally feels natural after three lessons. Clear drills, great energy and every session has a plan.' },
      { author: 'Pablo Mendez', rating: 5, text: 'My son joined the junior group and loves it. Small group, lots of hits and the games make him forget he is learning.' },
      { author: 'Sofia Navarro', rating: 4, text: 'Really helpful serve clinic and very patient coaching. Only knocked a star because the court ran over by ten minutes.' },
      { author: 'Javier Torres', rating: 2, text: 'Booked a match-play session and it was cancelled an hour before with no alternative offered. Frustrating when you have arranged your week around it.' },
      { author: 'Marta Coll', rating: 1, text: 'Missed my lesson because of traffic and was charged the full fee with no chance to reschedule. Very disappointing.' }
    ],
    emails: [
      { fromName: 'Lucia Ferrer', fromEmail: 'lucia.ferrer@example.com', subject: 'Tennis lessons for beginners', body: 'Hi, I have never played tennis before and would like to start with a few 1-to-1 lessons. Are you free this week? Thanks, Lucia' },
      { fromName: 'Daniel Costa', fromEmail: 'daniel.costa@example.com', subject: 'Quote for a 5-lesson pack', body: 'Hello, I would like a quote for a 5-lesson pack plus racket stringing. I play about twice a week. Thanks, Daniel' },
      { fromName: 'Nerea Gil', fromEmail: 'nerea.gil@example.com', subject: 'Unhappy with the group session', body: 'Hi, the junior group on Tuesday had six children in it and my daughter barely got a racket on the ball. I am really unhappy - please call me.' },
      { fromName: 'Hugo Pons', fromEmail: 'hugo.pons@example.com', subject: 'Racket string tension', body: 'Good morning, my racket is strung at 25kg and feels stiff. How much would it cost to restring it at 23kg? Thanks.' }
    ],
    leads: [
      { name: 'Lucia Ferrer', contact: 'lucia.ferrer@example.com', source: 'Website form', message: 'Hi, I have never played tennis before and want to start with a few 1-to-1 lessons. Can you help this week?', status: 'new' },
      { name: 'Marc Vidal', contact: '600 555 201', source: 'Website form', message: 'My daughter is 9 and wants to try the junior group - is there a place this Saturday?', status: 'new' },
      { name: 'Ana Serra', contact: 'ana.serra@example.com', source: 'Instagram DM', message: 'How much do you charge for match-play coaching? Just comparing a few coaches first.', status: 'new' },
      { name: 'Tomas Riera', contact: 'tomas.riera@example.com', source: 'Email', message: 'We are thinking about weekly lessons for the summer holidays - just looking for some general info for now.', status: 'new' }
    ],
    bookings: [
      { name: 'Sofia Navarro', contact: '600 555 310', service: 'Junior group session (max 4)', price: 18, dayOffset: 1, hour: 17, minute: 0 },
      { name: 'Elena Ruiz', contact: '600 555 177', service: '1-to-1 lesson (60 min)', price: 50, dayOffset: 2, hour: 10, minute: 0 }
    ],
    quotes: [
      { customerName: 'Daniel Costa', customerEmail: 'daniel.costa@example.com', notes: 'Two 1-to-1 lessons and a serve clinic. Valid for 14 days.', items: [{ name: '1-to-1 lesson (60 min)', qty: 2 }, { name: 'Serve clinic', qty: 1 }], status: 'sent', daysAgo: 2, followUpDue: true },
      { customerName: 'Elena Ruiz', customerEmail: 'elena.ruiz@example.com', notes: '5-lesson pack plus racket restringing.', items: [{ name: '5-lesson pack', qty: 1 }, { name: 'Racket stringing', qty: 1 }], status: 'accepted', daysAgo: 5 }
    ],
    documents: [
      { vendor: 'Tennis Warehouse Europe', ref: 'TW-8842', net: 240, vat: 50.4, total: 290.4, currency: 'EUR', rawText: 'Tennis Warehouse Europe\nInvoice No: TW-8842\nPractice balls, grips and strings €240.00\nVAT (21%): €50.40\nTotal: €290.40' }
    ]
  }
};

const PRESETS = { plumber: PLUMBER, electrician: ELECTRICIAN, handyman: HANDYMAN, tennis: TENNIS };

module.exports = { PRESETS, PLUMBER, TENNIS };
