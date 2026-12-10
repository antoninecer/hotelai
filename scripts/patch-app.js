// Injects the server-sync snippet into private/app.html (idempotent). Run after replacing the app build.
const fs=require('fs'),p=require('path'),f=p.join(__dirname,'..','private','app.html');
let h=fs.readFileSync(f,'utf8');h=h.replace(/<script id="srvsync">[\s\S]*?<\/script>/,'');
const sn=fs.readFileSync(p.join(__dirname,'sync-snippet.js'),'utf8');
if(!/<head>/.test(h))throw new Error('no <head>');
fs.writeFileSync(f,h.replace('<head>','<head><script id="srvsync">'+sn+'</script>'));console.log('sync snippet injected');
