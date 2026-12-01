import { Link, NavLink } from 'react-router-dom';
import { providerDestination } from './content/public-brand.js';
import { websiteDestination, workspaceDestination } from './public-origin.js';

export default function ProviderLink({ to, nav, ...props }) {
  const external = providerDestination(to);
  if (external) return <a href={external} rel="noreferrer" {...props} />;
  const destination = workspaceDestination(to) || websiteDestination(to);
  if (destination) return <a href={destination} {...props} />;
  const RouteLink = nav ? NavLink : Link;
  return <RouteLink to={to} {...props} />;
}
