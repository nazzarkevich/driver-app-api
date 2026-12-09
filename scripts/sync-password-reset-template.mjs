import { readFile } from 'node:fs/promises';
import { Resend } from 'resend';
import { setTimeout as pause } from 'node:timers/promises';

const template = JSON.parse(
  await readFile(
    new URL(
      '../src/email/templates/password-reset-template.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const client = new Resend(process.env.RESEND_API_KEY);
const apply = process.argv.includes('--publish');
function unwrap(result) {
  if (result.error)
    throw new Error(
      `Resend rejected template operation (${result.error.name})`,
    );
  return result.data;
}
let after;
let match;
do {
  const page = unwrap(
    await client.templates.list({ limit: 100, ...(after ? { after } : {}) }),
  );
  match = page.data.find((item) => item.alias === template.alias);
  after = page.has_more ? page.data.at(-1)?.id : undefined;
  if (!match && after) await pause(600);
} while (!match && after);
if (!apply) {
  console.log(
    `${template.alias}: ${match ? match.status : 'missing'} (run with --publish to sync)`,
  );
} else {
  await pause(600);
  const data = match
    ? unwrap(await client.templates.update(match.id, template))
    : unwrap(await client.templates.create(template));
  await pause(600);
  unwrap(await client.templates.publish(data.id));
  console.log(`${template.alias}: published (${data.id})`);
}
