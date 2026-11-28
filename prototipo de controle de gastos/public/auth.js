const $=selector=>document.querySelector(selector);
const form=$('#auth-form');
const password=$('#password');
const errorBox=$('#auth-error');
const page=document.body.dataset.page;
const hasSixDigits=value=>(value.match(/[0-9]/g)||[]).length>=6;
const hasSpecial=value=>/[^\p{L}\p{N}\s]/u.test(value);

async function checkSession(){try{const response=await fetch('/api/auth/session',{cache:'no-store'});const data=await response.json();if(data.authenticated)window.location.replace('/')}catch{}}
checkSession();

if(page==='register')password.addEventListener('input',()=>{
  $('#rule-digits').classList.toggle('valid',hasSixDigits(password.value));
  $('#rule-special').classList.toggle('valid',hasSpecial(password.value));
});

form.addEventListener('submit',async event=>{
  event.preventDefault();errorBox.textContent='';
  const username=$('#username').value.trim();const secret=password.value;
  if(page==='register'&&!/^[A-Za-z0-9._-]{3,32}$/.test(username)){errorBox.textContent='Use de 3 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.';return}
  if(page==='register'&&(!hasSixDigits(secret)||!hasSpecial(secret))){errorBox.textContent='A senha precisa ter pelo menos 6 números e 1 caractere especial.';return}
  const submit=form.querySelector('[type="submit"]');submit.disabled=true;
  try{const response=await fetch(`/api/auth/${page==='register'?'register':'login'}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:secret,remember:page==='login'&&$('#remember-me').checked})});const data=await response.json();if(!response.ok)throw new Error(data.error||'Não foi possível concluir. Tente novamente.');window.location.replace('/')}catch(error){errorBox.textContent=error.message}finally{submit.disabled=false}
});
