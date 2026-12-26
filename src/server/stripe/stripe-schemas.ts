import { z } from 'zod';

import { Constants } from '@/server/db/database.types';

const unixTime = z.int().transform((seconds) => new Date(seconds * 1000));

const reference = z.union([z.string(), z.object({ id: z.string() }).transform(({ id }) => id)]);

export const eventSchema = z
  .object({
    id: z.string().min(1),
    type: z.string().min(1),
    data: z.object({
      object: z.object({
        object: z.string(),
        id: z.string().nullish(),
        customer: reference.nullish(),
      }),
    }),
  })
  .transform(({ id, type, data: { object } }) => ({
    id,
    type,
    customerId: (object.object === 'customer' ? object.id : object.customer) ?? null,
  }));

export const subscriptionSchema = z
  .object({
    id: z.string(),
    status: z.enum(Constants.public.Enums.subscription_status),
    cancel_at_period_end: z.boolean(),
    cancel_at: unixTime.nullable(),
    items: z.object({
      // Exactly one item: guessing which of several decides access could grant the wrong plan.
      data: z.tuple([
        z.object({ current_period_end: unixTime, price: z.object({ id: z.string() }) }),
      ]),
    }),
  })
  .transform(({ id, status, cancel_at_period_end, cancel_at, items }) => {
    const [item] = items.data;
    return {
      id,
      status,
      priceId: item.price.id,
      // Flexible billing subscriptions set cancel_at to the period end and leave the flag false.
      cancelAtPeriodEnd:
        cancel_at_period_end || cancel_at?.getTime() === item.current_period_end.getTime(),
      currentPeriodEnd: item.current_period_end,
    };
  });

/** Just enough to name the customer when the rest of the subscription cannot be read. */
export const subscriptionOwnerSchema = z
  .looseObject({ id: z.string(), customer: reference })
  .transform((raw) => ({ id: raw.id, customerId: raw.customer, raw }));

export const openInvoiceSchema = z
  .object({
    id: z.string(),
    due_date: unixTime.nullable(),
    status_transitions: z.object({ finalized_at: unixTime.nullable() }),
    parent: z
      .object({ subscription_details: z.object({ subscription: reference }).nullish() })
      .nullable(),
  })
  .transform(({ id, due_date, status_transitions, parent }) => ({
    id,
    subscriptionId: parent?.subscription_details?.subscription ?? null,
    // Only emailed invoices have a due date. Automatic charges are owed once finalized.
    owedSince: due_date ?? status_transitions.finalized_at,
  }));

export const createdCustomerSchema = z.object({ id: z.string() });

export const hostedPageSchema = z.object({ url: z.url({ protocol: /^https?$/ }) });

export const pageSchema = z.object({ data: z.array(z.unknown()), has_more: z.boolean() });
