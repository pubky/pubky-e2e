import { sellingBlockReason } from '../src/lib/exit-country';

const country = process.argv[2] ?? '';
const source = process.argv[3] ?? 'Exit';
console.log(`${source} country: ${country || 'unread'}`);
const reason = sellingBlockReason(country, source);
if (reason) {
  console.error(reason);
  process.exit(1);
}
