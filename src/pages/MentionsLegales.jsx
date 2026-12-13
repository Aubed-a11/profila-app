import { Container, Typography, Box, Divider } from '@mui/material';
import SEOHead from '@components/common/SEOHead';

export default function MentionsLegales() {
  return (
    <>
      <SEOHead title="Mentions légales" canonical="/mentions-legales" />
      <Container maxWidth="md" sx={{ py: { xs: 6, md: 8 } }}>
        <Typography variant="h2" component="h1" gutterBottom>Mentions légales</Typography>
        <Divider sx={{ mb: 4 }} />

        <Section title="Éditeur du site">
          <p>Le site Profila est édité à titre personnel.</p>
          <p>Hébergeur : Hostinger International Ltd.</p>
        </Section>

        <Section title="Propriété intellectuelle">
          <p>L'ensemble des contenus présents sur ce site (textes, images, code) sont protégés par le droit de la propriété intellectuelle. Toute reproduction est interdite sans autorisation préalable.</p>
        </Section>

        <Section title="Données personnelles">
          <p>Le contenu de votre CV reste exclusivement dans votre navigateur (localStorage). Seuls les comptes facultatifs (email, empreinte du mot de passe, consommation de l'IA) sont enregistrés sur le serveur, voir la politique de confidentialité.</p>
        </Section>

        <Section title="Cookies">
          <p>Ce site n'utilise aucun cookie de traçage ou d'analyse. Le localStorage sauvegarde votre CV localement. Si vous vous connectez à un compte, un cookie de session strictement nécessaire (profila_session) est utilisé, voir la politique de confidentialité.</p>
        </Section>
      </Container>
    </>
  );
}

function Section({ title, children }) {
  return (
    <Box sx={{ mb: 4 }}>
      <Typography variant="h5" component="h2" gutterBottom fontWeight={600}>{title}</Typography>
      <Box sx={{ color: 'text.secondary', lineHeight: 1.8, '& p': { mb: 1 } }}>{children}</Box>
    </Box>
  );
}
