import { useState } from 'react';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Alert, Box, Button, CircularProgress, Container, Link, Paper, Tab, Tabs, TextField, Typography,
} from '@mui/material';
import SEOHead from '@components/common/SEOHead';
import { useAuth } from '@context/AuthContext';

const PASSWORD_HINT = '10 caractères minimum, avec au moins une lettre et un chiffre.';

export default function AuthPage() {
  const { status, user, login, register, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState(location.pathname === '/inscription' ? 'register' : 'login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const target = location.state?.from || '/builder';
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    const r = tab === 'login'
      ? await login(form.email, form.password)
      : await register(form.email, form.password, form.name.trim() || undefined);
    setBusy(false);
    if (r.ok) navigate(target, { replace: true });
    else setError(r.message);
  };

  let content;
  if (status === 'loading') {
    content = <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}><CircularProgress /></Box>;
  } else if (status === 'disabled') {
    content = (
      <Alert severity="info">
        Les comptes ne sont pas activés sur ce serveur. L’éditeur de CV reste utilisable sans compte ;
        seul l’assistant IA demande une connexion quand la base de données est activée.
      </Alert>
    );
  } else if (status === 'authenticated') {
    content = (
      <Box sx={{ textAlign: 'center' }}>
        <Typography sx={{ mb: 3 }}>Connecté en tant que <strong>{user.email}</strong> (plan {user.plan}).</Typography>
        <Box sx={{ display: 'flex', gap: 2, justifyContent: 'center' }}>
          <Button variant="contained" component={RouterLink} to="/builder">Créer mon CV</Button>
          <Button variant="outlined" onClick={logout}>Se déconnecter</Button>
        </Box>
      </Box>
    );
  } else {
    content = (
      <>
        <Tabs value={tab} onChange={(_, v) => { setTab(v); setError(''); }} variant="fullWidth" sx={{ mb: 3 }}>
          <Tab value="login" label="Se connecter" />
          <Tab value="register" label="Créer un compte" />
        </Tabs>
        <Box component="form" onSubmit={submit} noValidate sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {tab === 'register' && (
            <TextField label="Nom (facultatif)" value={form.name} onChange={set('name')} autoComplete="name" inputProps={{ maxLength: 120 }} />
          )}
          <TextField
            label="Adresse email" type="email" required value={form.email} onChange={set('email')}
            autoComplete="email" autoFocus
          />
          <TextField
            label="Mot de passe" type="password" required value={form.password} onChange={set('password')}
            autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
            helperText={tab === 'register' ? PASSWORD_HINT : ' '}
            inputProps={{ maxLength: 128 }}
          />
          {error && <Alert severity="error">{error}</Alert>}
          <Button type="submit" variant="contained" size="large" disabled={busy}>
            {busy ? <CircularProgress size={22} color="inherit" /> : tab === 'login' ? 'Se connecter' : 'Créer mon compte'}
          </Button>
          {tab === 'register' && (
            <Typography variant="body2" color="text.secondary">
              En créant un compte, tu acceptes les{' '}
              <Link component={RouterLink} to="/conditions-utilisation">conditions d’utilisation</Link>.
              Ton adresse email sert uniquement à te connecter.
            </Typography>
          )}
        </Box>
      </>
    );
  }

  return (
    <>
      <SEOHead title={tab === 'login' ? 'Connexion' : 'Créer un compte'} canonical="/connexion" />
      <Container maxWidth="xs" sx={{ py: { xs: 6, md: 10 } }}>
        <Paper variant="outlined" sx={{ p: { xs: 3, md: 4 }, borderRadius: 3 }}>
          <Typography variant="h4" component="h1" fontWeight={700} sx={{ mb: 1, textAlign: 'center' }}>
            Mon compte Profila
          </Typography>
          <Typography color="text.secondary" sx={{ mb: 3, textAlign: 'center' }}>
            Le compte donne accès à l’assistant IA, avec un quota hebdomadaire.
          </Typography>
          {content}
        </Paper>
      </Container>
    </>
  );
}
