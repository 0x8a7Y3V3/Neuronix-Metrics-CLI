# Security

Please report a security problem privately through GitHub's private vulnerability
reporting for this repository, and do not open a public issue with details.

The CLI keeps the API key in the user's own config file (readable by the owner
only) or reads it from the environment. It never prints the key in full, never
writes it anywhere else, and only sends it over https to the configured API.
