import {
  approved,
  decide,
  examine,
  forget,
  membership,
  organization,
  record,
  submit,
} from './catalog.mjs';
import { forCaller } from './discovery.mjs';
import { install, pins } from './installed.mjs';
import { declarations } from './packages.mjs';
import { propose, summary } from './portable.mjs';
import { addPerson, check, credential, init, Refusal, transaction } from './storage.mjs';

const arity = {
  init: [1],
  person: [3],
  org: [1],
  member: [3],
  submit: [3],
  inspect: [1, 2],
  approve: [2],
  reject: [2],
  revoke: [2],
  recommend: [0, 1],
  grant: [3],
  withdraw: [1],
  install: [2],
  rollback: [2],
  pins: [0],
  summary: [2],
  preview: [2, 5],
  apply: [4, 7],
};

function command(ctx, action, args) {
  const { db, actor } = ctx;
  const [first, second, third, fourth] = args;
  switch (action) {
    case 'person':
      check(actor.role === 'admin' && ['user', 'curator'].includes(second));
      return addPerson(db, first, second, third);
    case 'org':
      return organization(ctx, first);
    case 'member':
      return membership(ctx, ...args);
    case 'submit':
      return submit(ctx, ...args);
    case 'inspect':
      return examine(ctx, ...args);
    case 'approve':
    case 'reject':
    case 'revoke':
      return decide(ctx, action, ...args);
    case 'grant': {
      const item = record(approved(ctx, first, second));
      const requested = declarations(third.split(','));
      check(
        item.kind === 'ak-extension' &&
          JSON.stringify(requested) === JSON.stringify(item.capabilities),
        'List exactly the declared capabilities',
      );
      db.prepare('INSERT OR REPLACE INTO grants VALUES(?,?,?,?)').run(
        actor.id,
        first,
        second,
        JSON.stringify(requested),
      );
      return { ref: first, digest: second, granted: requested };
    }
    case 'withdraw': {
      const row = approved(ctx, first);
      check(row.kind === 'ak-extension');
      forget(db, actor.id, first);
      return { withdrawn: first };
    }
    case 'install':
    case 'rollback':
      return install(ctx, first, second, action === 'rollback');
    case 'pins':
      return pins(ctx);
    case 'summary':
      return summary(ctx, ...args);
    case 'preview':
      return propose(ctx, first, second, args.slice(2));
    case 'apply':
      return propose(ctx, first, second, args.slice(4), third, fourth);
    default:
      throw new Refusal('Unknown action');
  }
}

function main(root, profile, action, ...args) {
  check(
    Object.hasOwn(arity, action) && arity[action].includes(args.length),
    'Use STORE PROFILE ACTION and the exact arguments in README.md',
  );
  if (action === 'init') return init(root, profile, ...args);
  if (action === 'recommend') return forCaller(root, profile)(...args);
  return transaction(root, credential(profile), true, (ctx) => command(ctx, action, args));
}

try {
  console.log(JSON.stringify(main(...process.argv.slice(2)), null, 2));
} catch (error) {
  const detail =
    error instanceof Refusal ? error.message : 'Unable to process local file or registry';
  console.error(JSON.stringify({ error: detail }));
  process.exitCode = 1;
}
