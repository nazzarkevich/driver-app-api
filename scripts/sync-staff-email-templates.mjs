import { readFile } from 'node:fs/promises';
import { Resend } from 'resend';
import { setTimeout as pause } from 'node:timers/promises';

const templates = JSON.parse(
  await readFile(
    new URL('../src/email/templates/staff-templates.json', import.meta.url),
    'utf8',
  ),
);
const client = new Resend(process.env.RESEND_API_KEY);
const apply = process.argv.includes('--publish');
function unwrap(result) {
  if (result.error)
    throw new Error(`Resend rejected the operation (${result.error.name})`);
  return result.data;
}
let after;
const existing = [];
do {
  const page = unwrap(
    await client.templates.list({ limit: 100, ...(after ? { after } : {}) }),
  );
  existing.push(...page.data);
  after = page.has_more ? page.data.at(-1)?.id : undefined;
} while (after);
for (const template of templates) {
  const match = existing.find((item) => item.alias === template.alias);
  if (!apply) {
    console.log(
      `${template.alias}: ${match ? match.status : 'missing'} (run with --publish to sync)`,
    );
    continue;
  }
  await pause(600);
  const data = match
    ? unwrap(await client.templates.update(match.id, template))
    : unwrap(await client.templates.create(template));
  await pause(600);
  unwrap(await client.templates.publish(data.id));
  console.log(`${template.alias}: published (${data.id})`);
}
