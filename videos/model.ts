import * as fc from 'fast-check';
const when = ({ snapshot, event }: any) => snapshot.can(event);
const plain = { generate: fc.constant({}), when };
export const events: any = {
  'apply coupon': plain, 'empty cart': plain, undo: plain, checkout: plain, back: plain, 'try again': plain, 'new order': plain,
  'submit address': [
    { case: 'valid', generate: fc.constant({ address: '12 Elm St' }), when },
    { case: 'missing', generate: fc.constant({ address: '' }), when }
  ],
  pay: [
    { case: 'approved', generate: fc.constant({ card: '4242 4242' }), when },
    { case: 'declined', generate: fc.constant({ card: '9999 9999' }), when }
  ]
};
/** One requirement per transition in the model: source, event, target. */
const list: [string, string, string][] = [
  ['cart', 'apply coupon', 'cart'], ['cart', 'empty cart', 'empty'], ['cart', 'checkout', 'shipping'], ['empty', 'undo', 'cart'],
  ['shipping', 'submit address', 'payment'], ['shipping', 'submit address', 'address missing'], ['shipping', 'back', 'cart'],
  ['address missing', 'try again', 'shipping'], ['payment', 'pay', 'confirmed'], ['payment', 'pay', 'declined'], ['payment', 'back', 'shipping'],
  ['declined', 'try again', 'payment'], ['confirmed', 'new order', 'cart']
];
export const transitionIds = list.map((t) => t.join('|'));
export const transitions = Object.fromEntries(list.map(([from, type, to]) => [`${from}|${type}|${to}`,
  ({ event, snapshots }: any) => snapshots.at(-2)?.value === from && event.type === type && snapshots.at(-1)?.value === to]));
