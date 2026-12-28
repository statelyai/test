import { createMachine, types } from 'xstate';

export const checkoutMachine = createMachine({
  id: 'checkout',
  schemas: {
    context: types<{ coupon: boolean }>(),
    events: {
      'apply coupon': types<{}>(),
      'empty cart': types<{}>(),
      undo: types<{}>(),
      checkout: types<{}>(),
      'submit address': types<{ address: string }>(),
      pay: types<{ card: string }>(),
      back: types<{}>(),
      'try again': types<{}>(),
      'new order': types<{}>()
    }
  },
  context: { coupon: false },
  initial: 'cart',
  states: {
    cart: {
      on: {
        'apply coupon': { context: { coupon: true } },
        'empty cart': { target: 'empty' },
        checkout: { target: 'shipping' }
      }
    },
    empty: { on: { undo: { target: 'cart' } } },
    shipping: {
      on: {
        'submit address': ({ event }) =>
          event.address
            ? { target: 'payment' }
            : { target: 'address missing' },
        back: { target: 'cart' }
      }
    },
    'address missing': { on: { 'try again': { target: 'shipping' } } },
    payment: {
      on: {
        pay: ({ event }) =>
          event.card.startsWith('4')
            ? { target: 'confirmed' }
            : { target: 'declined' },
        back: { target: 'shipping' }
      }
    },
    declined: { on: { 'try again': { target: 'payment' } } },
    confirmed: {
      on: { 'new order': { target: 'cart', context: { coupon: false } } }
    }
  }
});

/** What the page should show in each state. */
export const expected = (s: any) => ({
  screen: s.value as string,
  total: s.value === 'empty' ? '$0' : s.context.coupon ? '$45' : '$50'
});
