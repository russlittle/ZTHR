import { loadCards, cardHash } from '@zthr/intent';
const cards = loadCards(process.argv[2]!);
for (const c of cards) console.log('accepted by the factory loader:', c.id, cardHash(c).slice(0, 12));
