import React, { useEffect, useState } from 'react';
type Settings={to:string;from:string;host:string;port:number;secure:boolean;user:string;hasPassword:boolean};
export function EmailSettings() {
  const [settings,setSettings]=useState<Settings>({to:'',from:'',host:'',port:587,secure:false,user:'',hasPassword:false});
  const [pass,setPass]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{void fetch('/api/email/settings').then(r=>r.json()).then(setSettings).catch(()=>setMessage('Could not load email settings.'));},[]);
  async function save(e:React.FormEvent) {
    e.preventDefault(); setBusy(true); setMessage('');
    try {
      const r=await fetch('/api/email/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...settings,pass})});
      if (!r.ok) throw new Error();
      setSettings(await r.json()); setPass(''); setMessage('Settings saved.');
    } catch {setMessage('Could not save settings. Check the fields.');} finally {setBusy(false);}
  }
  async function test() {
    setBusy(true);setMessage('');
    try {
      const r=await fetch('/api/email/test',{method:'POST'});
      if (!r.ok) throw new Error();
      setMessage('SMTP accepted the test email. Check your inbox.');
    } catch {setMessage('Test failed. Check the saved SMTP settings.');} finally {setBusy(false);}
  }
  return <details className="history"><summary>Email settings</summary>
    <p>Configure your SMTP sender to receive the two-hour digest. Settings, including the SMTP password, are stored locally in a plain-text file.</p>
    <form className="settings" onSubmit={e=>void save(e)}>
      <label>Recipient email<input type="email" value={settings.to} onChange={e=>setSettings({...settings,to:e.target.value})}/></label>
      <label>Sender email<input type="email" value={settings.from} onChange={e=>setSettings({...settings,from:e.target.value})}/></label>
      <label>SMTP host<input value={settings.host} onChange={e=>setSettings({...settings,host:e.target.value})}/></label>
      <label>SMTP port<input type="number" min="1" max="65535" value={settings.port} onChange={e=>setSettings({...settings,port:Number(e.target.value)})}/></label>
      <label>SMTP username<input value={settings.user} onChange={e=>setSettings({...settings,user:e.target.value})}/></label>
      <label>SMTP password<input type="password" autoComplete="new-password" placeholder={settings.hasPassword?'Saved; leave blank to keep':'Enter locally'} value={pass} onChange={e=>setPass(e.target.value)}/></label>
      <label className="check"><input type="checkbox" checked={settings.secure} onChange={e=>setSettings({...settings,secure:e.target.checked})}/> Use implicit TLS (usually port 465)</label>
      <div><button disabled={busy} type="submit">Save settings</button> <button disabled={busy} type="button" onClick={()=>void test()}>Send test email</button></div>
    </form>
    {message&&<p role="status">{message}</p>}
  </details>;
}

