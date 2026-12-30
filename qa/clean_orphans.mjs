import { dockerPy, cleanupQaTenant, countRemainingQaTenants } from './lib/qa_harness.mjs';

const raw = dockerPy(`
from sqlmodel import Session, select
from app import models
from app.db import engine
with Session(engine) as s:
    ids = [str(t.id) for t in s.exec(select(models.Tenant).where(models.Tenant.name.like("QA Diner %"))).all()]
    print(",".join(ids))
`);
const ids = raw.split(',').map((x) => Number(x.trim())).filter(Boolean);
for (const id of ids) {
  await cleanupQaTenant(id);
}
console.log('CLEANED_IDS:', ids, 'REMAINING:', countRemainingQaTenants());
