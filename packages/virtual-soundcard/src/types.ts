export interface HostNetworkInterface {
  name: string;
  address: string;
  netmask: string;
  mac: string;
  cidr?: string | null;
  family?: string;
  internal: boolean;
}
