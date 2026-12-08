import { createContext,useContext,useEffect,useState,ReactNode } from 'react';
import { api,setToken } from '../services/api';
import { User } from '../types';
type Ctx={user:User|null;login:(email:string,password:string)=>Promise<User>;register:(name:string,email:string,password:string)=>Promise<User>;logout:()=>void;loading:boolean};
const AuthContext=createContext<Ctx>(null!);
export function AuthProvider({children}:{children:ReactNode}) { const [user,setUser]=useState<User|null>(null);const [loading,setLoading]=useState(true);
 useEffect(()=>{if(localStorage.getItem('support_token'))api<{user:User}>('/auth/me').then(x=>setUser(x.user)).catch(()=>setToken(null)).finally(()=>setLoading(false));else setLoading(false)},[]);
 const accept=async(path:string,body:unknown)=>{const x=await api<{token:string;user:User}>(path,{method:'POST',body:JSON.stringify(body)});setToken(x.token);setUser(x.user);return x.user};
 return <AuthContext.Provider value={{user,loading,login:(email,password)=>accept('/auth/login',{email,password}),register:(name,email,password)=>accept('/auth/register',{name,email,password}),logout:()=>{setToken(null);setUser(null)}}}>{children}</AuthContext.Provider>;
}
export const useAuth=()=>useContext(AuthContext);
