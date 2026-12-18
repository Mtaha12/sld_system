# Build and deploy the same GitHub main commit for the frontend and backend.
param([string]$VpsHost = 'root@201.18.218.3')
ssh $VpsHost sld-deploy
exit $LASTEXITCODE
