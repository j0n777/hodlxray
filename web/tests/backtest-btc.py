# Usage: python3 web/tests/backtest-btc.py <address>   (EXTRA="YYYY-MM-DD=price,..." adds closes older than Kraken keeps)
# Independent recomputation of one Bitcoin address: transactions from blockstream.info (not the
# mempool.space the app uses), prices from Kraken daily closes (not DefiLlama), same average-cost rule.
import json, subprocess, sys, datetime
def get(u):
    return json.loads(subprocess.run(['curl','-s','-m','40',u],capture_output=True,text=True).stdout)
a=sys.argv[1]
txs=[]; last=None
while True:
    page=get(f'https://blockstream.info/api/address/{a}/txs/chain' + (f'/{last}' if last else ''))
    if not page: break
    txs+=page; last=page[-1]['txid']
    if len(page)<25: break
k=get('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440')
key=[x for x in k['result'] if x!='last'][0]
close={datetime.datetime.fromtimestamp(int(r[0]),datetime.UTC).date(): float(r[4]) for r in k['result'][key]}
# Days before Kraken's 720-day window: CoinGecko snapshot at 00:00 UTC of the next day (passed in by hand).
import os
for kv in os.environ.get('EXTRA','').split(','):
    if kv: d,v=kv.split('='); close[datetime.date.fromisoformat(d)]=float(v)
first=min(close)
qty=cost=realized=fees=0.0; nofx=0
for t in sorted(txs, key=lambda t: t['status']['block_time']):
    ts=t['status']['block_time']; d=datetime.datetime.fromtimestamp(ts,datetime.UTC).date()
    p=close.get(d)
    if p is None: nofx+=1; continue
    out=sum(v['value'] for v in t['vout'] if v.get('scriptpubkey_address')==a)
    inn=sum(v['prevout']['value'] for v in t['vin'] if v.get('prevout') and v['prevout'].get('scriptpubkey_address')==a)
    move=out-inn
    legs=[]
    if inn>0: legs.append(-t['fee']); move+=t['fee']
    if move: legs.append(move)
    for sat in sorted(legs):  # outflows (negative) first, as the app does
        q=sat/1e8
        if q>0: qty+=q; cost+=q*p
        else:
            avg=cost/qty if qty>0 else 0; c=avg*min(-q,qty); qty-= min(-q,qty); cost-=c
            realized+= -q*p - c
    if inn>0: fees+=t['fee']/1e8*p
now=list(close.values())[-1]
print(json.dumps({'address':a,'txs':len(txs),'first_day_with_price':str(first),'tx_without_price':nofx,'qty':round(qty,8),'cost_basis':round(cost,2),'value_now':round(qty*now,2),'realized':round(realized,2),'fees_usd':round(fees,2)}))
