// Protège une page : si les comptes sont activés sur le serveur (base de données
// configurée) et que personne n'est connecté, redirige vers /connexion puis
// revient ici après la connexion. Sans base de données (comptes désactivés), la
// page reste accessible comme avant : il n'y a aucun moyen de se connecter.
import { Navigate, useLocation } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
import { useAuth } from '@context/AuthContext';

export default function RequireAuth({ children }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh' }}>
        <CircularProgress aria-label="Vérification de la connexion" />
      </Box>
    );
  }
  if (status === 'anonymous') {
    return <Navigate to="/connexion" replace state={{ from: location.pathname + location.search }} />;
  }
  return children;
}
